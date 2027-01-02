const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');
const path = require('node:path');
const yazl = require('yazl');

const root = path.resolve(__dirname, '..');
const name = 'VirtualDesktop.Streamer.AASC.Setup.exe';
const factory = '8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51';
const original = '1f979dd7eee4ca7112057e511d804eecc5e9ae6e51876e72ddec881de424d1c3';
// 由已禁原厂强制更新的 1.34.19.0（8412fb16…）生成，包含插件引导、媒体钩子与主桌面编码器七项配置通知。
const bootstrap = '095f989c253e3ff948b0c16c41a07535bcd29bcea5c372309bc1fe6d3ee7492c';
const scripts = ['install-windows.ps1', 'install-data-windows.ps1', 'install-binaries-windows.ps1',
    'host-endpoint.ps1', 'installer-plan.ps1', 'installer-deploy.ps1'];
// 与 Client.Core 的协议依赖契约一致。仅选择已验证的第三方程序集，不打包 Android 系统库。
const protocol = [
    'K4os.Compression.LZ4', 'Microsoft.Experimental.Collections', 'Newtonsoft.Json', 'OpenTK-1.1',
    'SmartAssembly.Attributes', 'VirtualDesktop.Core', 'VirtualDesktop.Interfaces', 'VirtualDesktop.Mobile.Shared',
    'VirtualDesktop.Net', 'Xenko.Core.IO', 'Xenko.Core.Mathematics', 'Xenko.Core.MicroThreading',
    'Xenko.Core.Serialization', 'Xenko.Core.Shaders', 'Xenko.Core', 'Xenko.Games', 'Xenko.Graphics',
    'Xenko.OpenXR', 'Xenko.Rendering', 'Xenko.Shaders', 'Xenko.VR', 'Xenko'
].map(base => base + '.dll').sort();
const protocolHash = 'dede12a96e9dce987354e8cc8d0cb9eb7659aa9b62954a4bc974027eddb9cb67';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function run(command, args) {
    await new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd: root, stdio: 'inherit', shell: false });
        child.on('error', reject);
        child.on('exit', (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(command + ' 执行失败 ' + (signal || code)));
        });
    });
}
async function npmRun(script, args = []) {
    if (!process.env.npm_execpath) throw new Error('请使用 npm run package:installer');
    await run(process.execPath, [process.env.npm_execpath, 'run', script, '--', ...args]);
}

async function checkedFile(source, expected) {
    const info = await fs.lstat(source);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('仅允许普通文件：' + source);
    const sha = createHash('sha256');
    for await (const part of createReadStream(source)) sha.update(part);
    const sha256 = sha.digest('hex');
    if (expected && expected !== sha256) throw new Error('不匹配的安装输入：' + path.basename(source));
    return { source, bytes: info.size, sha256 };
}

function validateName(value) {
    if (!value || value.length >= 220 || value.split('/').some(segment =>
        !/^[A-Za-z0-9_+.-]+$/.test(segment) || segment.endsWith('.') ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(segment))) {
        throw new Error('不安全的包内文件名：' + value);
    }
}

async function collectProtocol(source, temp) {
    const files = [];
    const manifest = {};
    for (const item of protocol) {
        const file = await checkedFile(path.join(source, item));
        manifest[item] = file.sha256;
        files.push({ ...file, path: 'StreamerPlugins/@/assemblies/' + item });
    }
    if (hash(JSON.stringify(manifest)) !== protocolHash) throw new Error('原协议依赖与已核对的版本不一致');
    const index = path.join(temp, 'protocol-manifest.json');
    await fs.writeFile(index, JSON.stringify(manifest, null, 2) + '\n');
    files.push({ ...await checkedFile(index), path: 'StreamerPlugins/@/assemblies/protocol-manifest.json' });
    return files;
}

async function collectPublish(folder, prefix, result) {
    for (const entry of (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
        const file = path.join(folder, entry.name);
        if (entry.isSymbolicLink()) throw new Error('发布目录含链接：' + file);
        if (entry.isDirectory()) {
            await collectPublish(file, prefix + entry.name + '/', result);
            continue;
        }
        // 源目录是本次专用的干净发布目录，遇到意外的配置、备份或调试文件直接停止打包。
        if (!/\.(dll|exe|deps\.json|runtimeconfig\.json)$/i.test(entry.name) &&
            !(prefix.includes('/licenses/') && /\.(md|txt)$/i.test(entry.name))) {
            throw new Error('发布目录含未声明的文件：' + entry.name);
        }
        result.push({ ...await checkedFile(file), path: prefix + entry.name });
    }
}

async function publishWorkers(temp, files) {
    // 已有 publish:* 的 -o 固定指向历史输出，会混入旧文件。此处始终发布到本次创建的空目录。
    const projects = [
        ['tools/BrowserMedia/BrowserMedia.csproj', 'browser', 'BrowserMedia/@/'],
        ['../virtual-desktop-client/src/Client.BrowserCore/Client.BrowserCore.csproj', 'core', 'BrowserMedia/@/core/'],
        ['tools/PluginFeatures/PluginFeatures.csproj', 'features', 'StreamerPlugins/@/features/']
    ];
    for (const [project, part, prefix] of projects) {
        const output = path.join(temp, part);
        await run('dotnet', ['publish', project, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
            '-p:DebugType=None', '-p:DebugSymbols=false', '-o', output]);
        await collectPublish(output, prefix, files);
    }
    for (const file of ['PresentMon.exe', 'PresentMon-LICENSE.txt']) {
        files.push({ ...await checkedFile(path.resolve(root, '../remote-gamepad/tools', file)), path: 'StreamerPlugins/@/features/' + file });
    }
    // 随一体安装包内置原生虚拟 wintab32.dll（x64 / x86），供安装器自动部署到 System32 / SysWOW64。
    const wintabOut = path.resolve(root, 'native/wintab-bridge/out');
    const wintabFiles = [
        [path.join(wintabOut, 'x64/wintab32.dll'), 'WintabBridge/@/x64/wintab32.dll'],
        [path.join(wintabOut, 'x86/wintab32.dll'), 'WintabBridge/@/x86/wintab32.dll']
    ];
    let needBuildWintab = false;
    for (const [src] of wintabFiles) {
        try { await fs.access(src); } catch { needBuildWintab = true; }
    }
    if (needBuildWintab) {
        await run('bash', [path.resolve(root, 'native/wintab-bridge/build.sh')]);
    }
    for (const [src, targetPath] of wintabFiles) {
        files.push({ ...await checkedFile(src), path: targetPath });
    }
    const version = hash(JSON.stringify(files.map(({ path, sha256 }) => [path, sha256]))).slice(0, 12);
    for (const file of files) file.path = 'AASC/Tools/' + file.path.replace('/@/', '/' + version + '/');
    return version;
}

async function collectPackage(temp, setup, exe, vendor) {
    const installer = await checkedFile(setup, original);
    await checkedFile(exe, factory);
    const files = await collectProtocol(vendor, temp);
    await npmRun('build');
    const patched = path.join(temp, 'host');
    await npmRun('patch:media', [exe, path.join(root, 'src/Plugin.Host/bin/Release/net471'), patched]);
    const manifest = JSON.parse(await fs.readFile(path.join(patched, 'patch-manifest.json'), 'utf8'));
    if (manifest.patchVersion !== 3 || !manifest.mediaHooks || manifest.inputSha256 !== factory || manifest.outputSha256 !== bootstrap)
        throw new Error('原版插件引导输出与已审计版本不一致');
    const version = await publishWorkers(temp, files);
    files.push({ ...installer, path: 'VirtualDesktop.Streamer.Setup.exe' });
    for (const file of scripts) files.push({ ...await checkedFile(path.join(__dirname, file)), path: file });
    for (const [file, digest] of [
        ['VirtualDesktop.Streamer.exe', manifest.outputSha256],
        ['Aasc.Streamer.Plugin.Host.dll', manifest.hostSha256],
        ['Aasc.Streamer.Plugin.Sdk.dll', manifest.sdkSha256], ['patch-manifest.json']
    ]) files.push({ ...await checkedFile(path.join(patched, file), digest), path: file });
    for (const [project, assembly, target] of [
        ['PluginDashboard', 'Dashboard', 'plugin-dashboard.dll'], ['RemoteGamepad', 'RemoteGamepad', 'remote-gamepad.dll']
    ]) {
        const source = path.join(root, 'plugins', project, 'bin/Release/net471', 'Aasc.Streamer.Plugin.' + assembly + '.dll');
        files.push({ ...await checkedFile(source), path: 'AASC/VirtualDesktopStreamer/plugins/' + target });
    }
    return { version, files };
}

async function writeBundle(target, version, files) {
    const seen = new Set();
    const payloads = new Map();
    const index = { schema: 1, version, files: [] };
    for (const item of files) {
        validateName(item.path);
        const normalized = item.path.toLowerCase();
        if (seen.has(normalized)) throw new Error('包内路径重复：' + item.path);
        seen.add(normalized);
        index.files.push({ path: item.path, bytes: item.bytes, sha256: item.sha256 });
        payloads.set(item.sha256, item.source);
    }
    // 三个自包含工作程序共享大量相同的 .NET 运行时文件，压缩包按内容去重，解包时还原各自目录。
    const zip = new yazl.ZipFile();
    const writing = pipeline(zip.outputStream, createWriteStream(target, { flags: 'wx' }));
    zip.addBuffer(Buffer.from(JSON.stringify(index)), 'installer.json');
    for (const [digest, source] of payloads) zip.addFile(source, digest, { compress: digest !== original });
    zip.end();
    await writing;
    return { schema: 1, version, files: files.length, unique: payloads.size,
        installedBytes: files.reduce((sum, item) => sum + item.bytes, 0), digest: (await checkedFile(target)).sha256 };
}

async function main() {
    const { values } = parseArgs({ options: {
        setup: { type: 'string' }, 'factory-exe': { type: 'string' }, assemblies: { type: 'string' }
    } });
    const input = process.env.VD_STREAMER_SOURCE || path.resolve(root, '../../../VirtualDesktop_1.34.19.0_dwgx');
    const setup = path.resolve(values.setup || path.join(input, 'VirtualDesktop.Streamer.Setup.exe'));
    const factoryExe = path.resolve(values['factory-exe'] || path.join(input, 'Virtual Desktop Streamer/VirtualDesktop.Streamer.exe'));
    const assemblies = path.resolve(values.assemblies || process.env.VD_LAN_ASSEMBLIES || path.join(root, '../virtual-desktop-client/artifacts/android-vendor'));
    const output = path.join(root, 'artifacts/installer');
    await fs.mkdir(output, { recursive: true });
    const temp = await fs.mkdtemp(path.join(output, '.build-'));
    try {
        const { version, files } = await collectPackage(temp, setup, factoryExe, assemblies);
        const payload = path.join(temp, 'payload.zip');
        const result = await writeBundle(payload, version, files);
        await run('dotnet', ['build', 'tools/StreamerInstaller/StreamerInstaller.csproj', '-c', 'Release', '-o', path.join(temp, 'app'),
            '-p:PayloadPath=' + payload, '-p:PayloadSha256=' + result.digest]);
        const candidate = path.join(temp, 'app', name);
        // 从最终 PE 的托管资源重新读取每个文件，确认单文件可独立使用后再更新稳定产物。
        const restored = path.join(temp, 'verified');
        await npmRun('test:installer:core', ['--verify-exe', candidate, '--extract-to-new', restored]);
        // 使用最终还原出来的协议库验证原协议音频事件与设置类型，避免误用开发机上的完整依赖目录。
        const protocolDir = path.join(restored, 'AASC/Tools/StreamerPlugins', version, 'assemblies');
        await run(process.execPath, [process.env.npm_execpath, '--prefix', '../virtual-desktop-client',
            'run', 'test:protocol', '--', protocolDir]);
        const { bytes, sha256 } = await checkedFile(candidate);
        await fs.rename(candidate, path.join(output, name));
        const report = { ...result, filename: name, bytes, sha256, original, factory, bootstrap };
        await fs.writeFile(path.join(output, 'installer-build.json'), JSON.stringify(report, null, 2) + '\n');
        console.log(JSON.stringify(report, null, 2));
    } finally {
        // 仅清理本次独占的临时输出，不遍历历史分发目录和用户指定的输入位置。
        await fs.rm(temp, { recursive: true, force: true });
    }
}

module.exports = { validateName, checkedFile, writeBundle, collectProtocol, collectPublish };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
