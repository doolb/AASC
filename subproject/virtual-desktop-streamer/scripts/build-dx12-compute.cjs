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
    if (!['build', 'test', 'h264'].includes(mode)) throw new Error('mode must be build, test or h264');
    await fs.mkdir(output, { recursive: true });
    // 编译器仅接受可执行文件路径，通过参数数组调用，不拼接shell命令。
    const nativeCompiler = process.env.DX12_PROBE_NATIVE_CXX || 'g++';
    const windowsCompiler = process.env.DX12_PROBE_WIN_CXX || (process.platform === 'win32' ? 'g++' : 'x86_64-w64-mingw32-g++');
    const common = ['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror'];
    const referenceTest = path.join(output, process.platform === 'win32' ? 'reference-tests.exe' : 'reference-tests');
    await run(nativeCompiler, [...common, path.join(source, 'reference-tests.cpp'), '-o', referenceTest]);
    await run(referenceTest, []);
    if (mode === 'test') return;
    if (mode === 'h264') {
        const fixtureTool = path.join(output, process.platform === 'win32' ? 'h264-fixtures.exe' : 'h264-fixtures');
        const fixtures = path.join(root, 'artifacts', 'dx12-h264-fixtures');
        await run(nativeCompiler, [...common, path.join(source, 'h264-fixtures.cpp'), '-o', fixtureTool]);
        await run(fixtureTool, [fixtures]);
        await run(process.execPath, [path.join(__dirname, 'test-dx12-h264.cjs'), fixtures]);
        return;
    }
    await run(windowsCompiler, [...common, '-static', '-static-libgcc', '-static-libstdc++',
        path.join(source, 'main.cpp'), '-o', path.join(output, 'Dx12ComputeProbe.exe'),
        '-ld3d12', '-ld3d11', '-ldxgi', '-ld3dcompiler_47', '-lole32', '-luuid']);
    await fs.mkdir(path.join(output, 'shaders'), { recursive: true });
    const files = ['Dx12ComputeProbe.exe', 'shaders/color-convert.hlsl', 'shaders/transform.hlsl', 'test-dx12-compute-windows.ps1'];
    for (const file of files.slice(1, 3)) await fs.copyFile(path.join(source, file), path.join(output, file));
    await fs.copyFile(path.join(root, 'scripts', files[3]), path.join(output, files[3]));
    const manifest = { schemaVersion: 2, scope: 'compute-and-shared-texture-ipcm-baseline', files: [] };
    for (const file of files) {
        const data = await fs.readFile(path.join(output, file));
        manifest.files.push({ path: file, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    }
    await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`Windows probe built: ${output}`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
