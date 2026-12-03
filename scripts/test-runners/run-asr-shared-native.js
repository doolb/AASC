'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createReadStream } = require('node:fs');
const crypto = require('node:crypto');
const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '../..');
const generated = path.join(root, 'build/android-asr-shared');
const work = path.join(generated, 'proof');
const ortName = 'onnxruntime-linux-x64-glibc2_17-Release-1.23.2';

async function run(file, args, options = {}) {
    try {
        const result = await execFileAsync(file, args, { cwd: root, maxBuffer: 16 * 1024 * 1024, ...options });
        if (result.stdout) process.stdout.write(result.stdout);
        return result;
    } catch (error) { throw new Error(`${file} 失败(code=${error.code}, signal=${error.signal}):\n${error.stdout || ''}\n${error.stderr || error.message}`); }
}

async function nativeUnit() {
    const headers = path.join(generated, 'ort-headers');
    await run('unzip', ['-oq', path.join(generated, 'onnxruntime-headers-1.23.2.zip'),
        `${ortName}/include/*`, `${ortName}/lib/*`, '-d', headers]);
    const ort = path.join(headers, ortName);
    const binary = path.join(work, 'asr-shared-weights-test');
    await run('c++', ['-std=c++17', '-O1', '-pthread',
        `-I${path.join(root, 'src/apps/android-display/native-asr')}`, `-I${path.join(ort, 'include')}`,
        path.join(root, 'tests/native/asr-shared-weights.test.cc'), `-L${path.join(ort, 'lib')}`,
        `-Wl,-rpath,${path.join(ort, 'lib')}`, '-lonnxruntime', '-o', binary]);
    const modelPath = path.join(root, 'res/models/sensevoice/model.int8.onnx');
    const memoryMode = process.argv.indexOf('--memory');
    const args = memoryMode >= 0 ? ['--memory', process.argv[memoryMode + 1] || '', modelPath]
        : process.argv.includes('--model') ? [modelPath] : [];
    await run(binary, args);
}

// 所有远端参数按 POSIX 单引号转义；不依赖 adb 对空格或 Unicode 路径的隐式处理。
const quote = value => `'${String(value).replace(/'/g, "'\\''")}'`;

async function deviceProof(serial) {
    if (!serial || serial.startsWith('--')) throw new Error('请在 --device 后明确提供 ADB 序列号');
    const sdk = process.env.ANDROID_HOME || '/opt/android-sdk';
    const baseAar = path.join(root, 'src/apps/android-display/app/libs/sherpa-onnx-1.12.35.aar');
    const independent = process.argv.includes('--independent');
    const aar = independent ? baseAar : path.join(generated, 'sherpa-onnx-aasc-shared.aar');
    const extracted = path.join(work, independent ? 'independent' : 'shared');
    await fs.mkdir(extracted, { recursive: true });
    await run('unzip', ['-oq', aar, 'classes.jar', 'jni/arm64-v8a/*', '-d', extracted]);
    const kotlinRoot = path.join(process.env.HOME, '.gradle/caches/modules-2/files-2.1/org.jetbrains.kotlin/kotlin-stdlib');
    // D8 36 支持的 metadata 上限是 Kotlin 2.2；固定选择兼容版本，不随其他工程缓存升级。
    const versions = (await fs.readdir(kotlinRoot)).filter(version => /^2\.[012]\./.test(version))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    let kotlin;
    for (const version of versions) {
        const versionRoot = path.join(kotlinRoot, version);
        for (const hash of await fs.readdir(versionRoot)) {
            const candidates = await fs.readdir(path.join(versionRoot, hash));
            const jar = candidates.find(file => /^kotlin-stdlib-[\d.]+\.jar$/.test(file));
            if (jar) { kotlin = path.join(versionRoot, hash, jar); break; }
        }
        if (kotlin) break;
    }
    if (!kotlin) throw new Error('缺少 Gradle 缓存的 Kotlin stdlib');
    const androidJar = path.join(sdk, 'platforms/android-34/android.jar');
    const classes = path.join(extracted, 'classes');
    const dex = path.join(extracted, 'dex');
    await fs.mkdir(classes, { recursive: true });
    await fs.mkdir(dex, { recursive: true });
    const apiJar = path.join(extracted, 'classes.jar');
    await run('javac', ['--release', '8', '-cp', [apiJar, kotlin, androidJar].join(path.delimiter),
        '-d', classes, path.join(root, 'tests/native/AsrSharedProof.java')]);
    await run('jar', ['cf', path.join(extracted, 'proof.jar'), '-C', classes, '.']);
    const tools = (await fs.readdir(path.join(sdk, 'build-tools'))).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    await run(path.join(sdk, 'build-tools', tools[0], 'd8'), ['--min-api', '26', '--lib', androidJar,
        '--output', dex, path.join(extracted, 'proof.jar'), apiJar, kotlin]);
    const ndk = process.env.AASC_ASR_NDK_ROOT || path.join(sdk, 'ndk/28.2.13676358');
    const affinity = path.join(extracted, 'libcpu_affinity.so');
    await run(path.join(ndk, 'toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang++'),
        ['-shared', '-fPIC', path.join(root, 'src/apps/android-display/app/src/main/cpp/cpu_affinity.cpp'), '-llog', '-o', affinity]);
    const remote = '/data/local/tmp/aasc-asr-shared-proof';
    await run('adb', ['-s', serial, 'shell', `mkdir -p ${quote(remote)}`]);
    const files = [
        [path.join(dex, 'classes.dex'), 'classes.dex'], [affinity, 'libcpu_affinity.so'],
        [path.join(ndk, 'toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so'), 'libc++_shared.so'],
        [path.join(extracted, 'jni/arm64-v8a/libonnxruntime.so'), 'libonnxruntime.so'],
        [path.join(extracted, 'jni/arm64-v8a/libsherpa-onnx-jni.so'), 'libsherpa-onnx-jni.so'],
        [path.join(root, 'res/models/sensevoice/model.int8.onnx'), 'model.onnx'],
        [path.join(root, 'res/models/sensevoice/tokens.txt'), 'tokens.txt'],
        [process.env.AASC_ASR_PROOF_WAV || path.join(root, 'res/models/sensevoice/test_wavs/你好，小爱.wav'), 'sample.wav']
    ];
    for (const [local, name] of files) {
        const hash = crypto.createHash('sha256');
        for await (const chunk of createReadStream(local)) hash.update(chunk);
        const digest = hash.digest('hex');
        let existing = '';
        try {
            const result = await execFileAsync('adb', ['-s', serial, 'shell', `sha256sum ${quote(`${remote}/${name}`)}`]);
            existing = result.stdout.trim().split(/\s+/)[0];
        } catch (_) { /* 首次上传或设备不提供 sha256sum 时走正常 push */ }
        if (existing === digest) console.log(`SHA-256 一致，复用设备测试文件：${name}`);
        else await run('adb', ['-s', serial, 'push', local, `${remote}/${name}`]);
    }
    const bigMask = process.env.AASC_ASR_PROOF_BIG_MASK || '16';
    const littleMask = process.env.AASC_ASR_PROOF_LITTLE_MASK || '15';
    const littleThreads = process.env.AASC_ASR_PROOF_LITTLE_THREADS || '4';
    const groups = process.env.AASC_ASR_PROOF_GROUPS || 'both';
    if (!['both', 'big', 'little'].includes(groups)) throw new Error('测试核组必须是 both/big/little');
    for (const value of [bigMask, littleMask, littleThreads]) {
        if (!/^\d+$/.test(value)) throw new Error('测试 mask 和线程数必须是非负整数');
    }
    console.log(`独立进程验证：${independent ? '原始AAR对照' : '共享权重AAR'}；bigMask=${bigMask} littleMask=${littleMask} littleThreads=${littleThreads}`);
    await run('adb', ['-s', serial, 'shell',
        `CLASSPATH=${quote(`${remote}/classes.dex`)} LD_LIBRARY_PATH=${quote(remote)} timeout 180 app_process -Djava.library.path=${quote(remote)} /system/bin --nice-name=aasc-asr-proof com.aasc.display.AsrSharedProof ${quote(remote)} ${quote(bigMask)} ${quote(littleMask)} ${quote(littleThreads)} ${independent ? 'independent' : 'shared'} ${groups}`],
    { timeout: 240000 });
}

async function main() {
    await fs.mkdir(work, { recursive: true });
    if (process.argv.includes('--jvm')) {
        const androidRoot = path.join(root, 'src/apps/android-display');
        await run(path.join(androidRoot, 'gradlew'), [':app:testDebugUnitTest',
            ...(process.argv.includes('--speech')
                ? ['--tests', 'com.aasc.display.SpeechInferenceLifecycleTest', '--tests', 'com.aasc.display.VoiceprintGpuClusteringTest']
                : ['--tests', 'com.aasc.display.Asr*', '--tests', 'com.aasc.display.CpuClusterTest']),
            '-PaascEmbeddedNode=false', `-PaascBuildDirectory=${path.join(generated, 'jvm-test')}`,
            '--no-daemon', '--max-workers=1', '-Dorg.gradle.jvmargs=-Xmx1024m -Dfile.encoding=UTF-8'], { cwd: androidRoot });
        return;
    }
    const device = process.argv.indexOf('--device');
    if (device >= 0) await deviceProof(process.argv[device + 1]); else await nativeUnit();
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
