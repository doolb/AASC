const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'tools', 'Dx12ComputeProbe');
const output = path.join(root, 'artifacts', 'dx12-compute');

async function run(command, args) {
    await new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd: root, stdio: 'inherit', shell: false });
        child.once('error', reject);
        child.once('exit', (code, signal) => {
            if (code === 0) return resolve();
            reject(new Error(`${command} failed: ${signal || code}`));
        });
    });
}

async function main() {
    const mode = process.argv[2] || 'build';
    if (!['build', 'test', 'h264', 'intra', 'bands', 'scale', 'probe', 'native', 'package'].includes(mode)) throw new Error('mode must be build, test, h264, intra, bands, scale, probe, native or package');
    await fs.mkdir(output, { recursive: true });
    // 编译器仅接受可执行文件路径，通过参数数组调用，不拼接shell命令。
    const nativeCompiler = process.env.DX12_PROBE_NATIVE_CXX || 'g++';
    const windowsCompiler = process.env.DX12_PROBE_WIN_CXX || (process.platform === 'win32' ? 'g++' : 'x86_64-w64-mingw32-g++');
    const common = ['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror'];
    if (mode === 'scale' || mode === 'probe') {
        const target = mode === 'scale' ? ['scale-check.cpp', 'ScaleCheck.exe'] : ['main.cpp', 'Dx12ComputeProbe.exe'];
        await run(windowsCompiler, [...common, '-static', path.join(source, target[0]),
            '-o', path.join(output, target[1]), '-lbcrypt', '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lole32', '-luuid']);
        return;
    }
    if (mode === 'native') {
        for (const [name, flags] of [['AascGpuEncoder.dll', ['-shared']], ['NativeEncoderProbe.exe', ['-DAASC_NATIVE_PROBE']]]) {
            await run(windowsCompiler, [...common, '-static', ...flags, path.join(source, 'native-session.cpp'),
                '-o', path.join(output, name), '-lbcrypt', '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lole32', '-luuid']);
        }
        return;
    }
    if (mode !== 'package') {
        await run(windowsCompiler, [...common, '-static', path.join(source, 'decode-support.cpp'),
            '-o', path.join(output, 'DecodeSupport.exe'), '-ld3d12', '-ld3d11', '-ldxgi', '-luuid']);
        const referenceTest = path.join(output, process.platform === 'win32' ? 'reference-tests.exe' : 'reference-tests');
        await run(nativeCompiler, [...common, path.join(source, 'reference-tests.cpp'), '-o', referenceTest]);
        await run(referenceTest, []);
        if (mode === 'test') return;
        if (mode === 'h264' || mode === 'intra' || mode === 'bands') {
            const fixtureTool = path.join(output, process.platform === 'win32' ? 'h264-fixtures.exe' : 'h264-fixtures');
            const fixtures = path.join(root, 'artifacts', mode === 'bands' ? 'dx12-bands-fixtures' : mode === 'intra' ? 'dx12-intra-fixtures' : 'dx12-h264-fixtures');
            await run(nativeCompiler, [...common, path.join(source, mode !== 'h264' ? 'intra-fixtures.cpp' : 'h264-fixtures.cpp'), '-o', fixtureTool]);
            await run(fixtureTool, mode === 'bands' ? [fixtures, 'bands'] : [fixtures]);
            await run(process.execPath, [path.join(__dirname, 'test-dx12-h264.cjs'), fixtures]);
            return;
        }
        await run(windowsCompiler, [...common, '-static', '-static-libgcc', '-static-libstdc++',
            path.join(source, 'main.cpp'), '-o', path.join(output, 'Dx12ComputeProbe.exe'),
            '-lbcrypt', '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lole32', '-luuid']);
        for (const [name, flags] of [['AascGpuEncoder.dll', ['-shared']], ['NativeEncoderProbe.exe', ['-DAASC_NATIVE_PROBE']]]) {
            await run(windowsCompiler, [...common, '-static', ...flags, path.join(source, 'native-session.cpp'),
                '-o', path.join(output, name), '-lbcrypt', '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lole32', '-luuid']);
        }
        await run(windowsCompiler, [...common, '-static', path.join(source, 'scale-check.cpp'),
            '-o', path.join(output, 'ScaleCheck.exe'), '-lbcrypt', '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lole32', '-luuid']);
    }
    await fs.mkdir(path.join(output, 'shaders'), { recursive: true });
    const files = ['ScaleCheck.exe', 'Dx12ComputeProbe.exe', 'NativeEncoderProbe.exe', 'AascGpuEncoder.dll', 'DecodeSupport.exe', 'shaders/color-convert.hlsl', 'shaders/transform.hlsl', 'shaders/intra.hlsl', 'shaders/intra-core.h', 'shaders/intra-parallel.h', 'shaders/packet.hlsl', 'test-dx12-compute-windows.ps1'];
    for (const file of files.filter(file => file.startsWith('shaders/'))) await fs.copyFile(path.join(source, file), path.join(output, file));
    // CPU和GPU共用唯一来源码表，避免两份表维护漂移。
    const tables = (await fs.readFile(path.join(source, 'cavlc-tables.h'), 'utf8'))
        .replace('#pragma once', '').replace('#include <cstdint>', '')
        .replace('namespace probe::h264 {', '').replace(/}\s*$/, '')
        .replaceAll('inline constexpr uint8_t', 'static const uint').replaceAll('(uint8_t)', '(uint)');
    await fs.writeFile(path.join(output, 'shaders/cavlc-tables.hlsl'), tables);
    files.push('shaders/cavlc-tables.hlsl');
    await fs.copyFile(path.join(root, 'scripts', 'test-dx12-compute-windows.ps1'), path.join(output, 'test-dx12-compute-windows.ps1'));
    await fs.copyFile(path.join(source, 'minih264-CC0.txt'), path.join(output, 'minih264-CC0.txt'));
    files.push('minih264-CC0.txt', 'test-dx12-packet-windows.ps1');
    await fs.copyFile(path.join(root, 'scripts', 'test-dx12-packet-windows.ps1'), path.join(output, 'test-dx12-packet-windows.ps1'));
    files.push('test-dx12-parallel-windows.ps1');
    await fs.copyFile(path.join(root, 'scripts', 'test-dx12-parallel-windows.ps1'), path.join(output, 'test-dx12-parallel-windows.ps1'));
    files.push('test-scale-native-windows.ps1');
    await fs.copyFile(path.join(root, 'scripts', 'test-scale-native-windows.ps1'), path.join(output, 'test-scale-native-windows.ps1'));
    const manifest = { schemaVersion: 7, scope: 'compute-native-dxgi-shared-texture-intra-and-ipcm', files: [] };
    for (const file of files) {
        const data = await fs.readFile(path.join(output, file));
        manifest.files.push({ path: file, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    }
    await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`Windows probe built: ${output}`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
