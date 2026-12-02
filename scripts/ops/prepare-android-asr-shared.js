'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const SHERPA_REVISION = '21473b6bd2f3ed317426b05f27bab09fd160d0a0';
const SOURCE_SHA256 = 'b0388098c09fec7c178cd86df3a16ff0478a2888d571c4d1c1ac196096d9b920';
const BASE_AAR_SHA256 = '43cfb818461da559016bd10647c95192f4683c02792b9d9116aba30e2324858e';
const SOURCE_URL = 'https://codeload.github.com/k2-fsa/sherpa-onnx/tar.gz/refs/tags/v1.12.35';
const NDK_VERSION = '28.2.13676358';
const ORT_ARCHIVE = 'onnxruntime-linux-x64-glibc2_17-Release-1.23.2';
const ORT_HEADERS_SHA256 = '77ea3532dfdd8d5c66918429f7eacd80c1fea834941a14746adf3109f8e7b830';

function sha256(data) { return crypto.createHash('sha256').update(data).digest('hex'); }

function replaceExactlyOnce(source, before, after) {
    const first = source.indexOf(before);
    if (first < 0 || source.indexOf(before, first + before.length) !== -1) {
        throw new Error('Sherpa 固定源码不符合补丁预期，停止构建，避免生成未共享权重的产物');
    }
    return source.slice(0, first) + after + source.slice(first + before.length);
}

// 补丁只作用于文件系统 SenseVoice。AssetManager 路径仍沿用上游加载；正式显示端使用私有模型文件。
function patchSenseVoice(source) {
    let result = replaceExactlyOnce(source, '#include <algorithm>', '#include "aasc-shared-sensevoice-weights.h"\n\n#include <algorithm>');
    result = replaceExactlyOnce(result,
        '    auto buf = ReadFile(config_.sense_voice.model);\n    Init(buf.data(), buf.size());',
        '    shared_weights_ = aasc_asr_shared::Acquire(config_.sense_voice.model);\n    Init(const_cast<void*>(shared_weights_->data()), shared_weights_->size());');
    result = replaceExactlyOnce(result,
        '    sess_ = std::make_unique<Ort::Session>(env_, model_data, model_data_length,\n                                           sess_opts_);',
        '    if (shared_weights_) {\n      sess_ = shared_weights_->CreateSession(env_, sess_opts_);\n    } else {\n      sess_ = std::make_unique<Ort::Session>(env_, model_data, model_data_length, sess_opts_);\n    }');
    result = replaceExactlyOnce(result, '  std::unique_ptr<Ort::Session> sess_;',
        '  // 先销毁 session，再销毁其引用的 initializer 和只读模型映射。\n  std::shared_ptr<aasc_asr_shared::SharedWeights> shared_weights_;\n  std::unique_ptr<Ort::Session> sess_;');
    return result;
}

async function patchSourceTree(sourceRoot, nativeRoot) {
    const csrc = path.join(sourceRoot, 'sherpa-onnx/csrc');
    const jni = path.join(sourceRoot, 'sherpa-onnx/jni');
    const modelPath = path.join(csrc, 'offline-sense-voice-model.cc');
    const source = await fs.promises.readFile(modelPath, 'utf8');
    await fs.promises.writeFile(modelPath, patchSenseVoice(source));
    await fs.promises.copyFile(path.join(nativeRoot, 'shared-sensevoice-weights.h'), path.join(csrc, 'aasc-shared-sensevoice-weights.h'));
    await fs.promises.copyFile(path.join(nativeRoot, 'shared-sensevoice-weights.h'), path.join(jni, 'shared-sensevoice-weights.h'));
    await fs.promises.copyFile(path.join(nativeRoot, 'shared-weights-jni.cc'), path.join(jni, 'aasc-shared-weights-jni.cc'));
    const cmakePath = path.join(jni, 'CMakeLists.txt');
    await fs.promises.writeFile(cmakePath, replaceExactlyOnce(await fs.promises.readFile(cmakePath, 'utf8'),
        'set(sources\n', 'set(sources\n  aasc-shared-weights-jni.cc\n'));
    const exportsPath = path.join(jni, 'sherpa-onnx-symbols.lds');
    await fs.promises.writeFile(exportsPath, replaceExactlyOnce(await fs.promises.readFile(exportsPath, 'utf8'),
        '    Java_com_k2fsa_sherpa_onnx*;', '    Java_com_k2fsa_sherpa_onnx*;\n    Java_com_aasc_display_AsrSharedWeights*;'));
    // 共享加载新增的解析/映射异常必须转换成 Java 异常；不能越过 JNI 边界终止进程。
    const recognizerJni = path.join(jni, 'offline-recognizer.cc');
    await fs.promises.writeFile(recognizerJni, replaceExactlyOnce(await fs.promises.readFile(recognizerJni, 'utf8'),
        '  auto model = new sherpa_onnx::OfflineRecognizer(config);\n\n  return (jlong)model;',
        `  return SafeJNI(env, "OfflineRecognizer_newFromFile", [&]() -> jlong {
    try {
      return reinterpret_cast<jlong>(new sherpa_onnx::OfflineRecognizer(config));
    } catch (const std::bad_alloc&) {
      jclass type = env->FindClass("java/lang/OutOfMemoryError");
      if (type) { env->ThrowNew(type, "ASR native allocation failed"); env->DeleteLocalRef(type); }
      return 0;
    }
  }, static_cast<jlong>(0));`));
}

async function isValidArtifact(root, fingerprint) {
    try {
        const manifest = JSON.parse(await fs.promises.readFile(path.join(root, 'manifest.json'), 'utf8'));
        if (manifest.schemaVersion !== 1 || manifest.fingerprint !== fingerprint) return false;
        const artifact = await fs.promises.readFile(path.join(root, 'sherpa-onnx-aasc-shared.aar'));
        return manifest.aarSha256 === sha256(artifact);
    } catch (_) { return false; }
}

async function prepareAndroidAsrShared(options = {}) {
    const projectRoot = options.projectRoot || path.resolve(__dirname, '../..');
    const outputRoot = path.join(projectRoot, 'build/android-asr-shared');
    const nativeRoot = path.join(projectRoot, 'src/apps/android-display/native-asr');
    const baseAar = path.join(projectRoot, 'src/apps/android-display/app/libs/sherpa-onnx-1.12.35.aar');
    const androidHome = process.env.ANDROID_HOME || '/opt/android-sdk';
    const ndkRoot = process.env.AASC_ASR_NDK_ROOT || path.join(androidHome, 'ndk', NDK_VERSION);
    if (sha256(await fs.promises.readFile(baseAar)) !== BASE_AAR_SHA256) throw new Error('原始 Sherpa AAR SHA-256 不匹配');
    const inputs = await Promise.all([
        fs.promises.readFile(__filename),
        fs.promises.readFile(path.join(nativeRoot, 'shared-sensevoice-weights.h')),
        fs.promises.readFile(path.join(nativeRoot, 'shared-weights-jni.cc')),
        fs.promises.readFile(path.join(ndkRoot, 'source.properties'))
    ]);
    const fingerprint = sha256(Buffer.concat(inputs));
    if (await isValidArtifact(outputRoot, fingerprint)) return path.join(outputRoot, 'sherpa-onnx-aasc-shared.aar');
    const run = async (file, args, env = process.env) => {
        try {
            const result = await execFileAsync(file, args, { cwd: projectRoot, env, maxBuffer: 32 * 1024 * 1024 });
            if (options.verbose && result.stdout) process.stdout.write(result.stdout);
            return result;
        } catch (error) {
            throw new Error(`${file} 执行失败：${error.stderr || error.stdout || error.message}`);
        }
    };
    await fs.promises.mkdir(outputRoot, { recursive: true });
    const archivePath = path.join(outputRoot, 'sherpa-onnx-1.12.35.tar.gz');
    let archiveValid = false;
    try { archiveValid = sha256(await fs.promises.readFile(archivePath)) === SOURCE_SHA256; } catch (_) { /* 尚未下载 */ }
    if (!archiveValid) {
        const temporary = `${archivePath}.download-${process.pid}`;
        await run('curl', ['-fLsS', '--retry', '2', '--connect-timeout', '15', '--max-time', '180', SOURCE_URL, '-o', temporary]);
        if (sha256(await fs.promises.readFile(temporary)) !== SOURCE_SHA256) throw new Error('Sherpa 源码归档 SHA-256 不匹配');
        await fs.promises.rename(temporary, archivePath);
    }
    // 同一固定源码复用编译中间目录；输入指纹负责失效与重新打补丁，避免每次源码更新重编全部依赖。
    // 工作目录记录仅允许当前根下的十六进制目录名，不接受外部路径。
    const workMetadataFile = path.join(outputRoot, 'work.json');
    let workDirectory = SHERPA_REVISION.slice(0, 16);
    try {
        const previous = JSON.parse(await fs.promises.readFile(workMetadataFile, 'utf8'));
        if (previous.sourceRevision === SHERPA_REVISION && /^[a-f0-9]{16}$/.test(previous.directory)) workDirectory = previous.directory;
    } catch (_) { /* 首次准备没有工作目录记录 */ }
    await fs.promises.writeFile(workMetadataFile, JSON.stringify({ sourceRevision: SHERPA_REVISION, directory: workDirectory }));
    const workRoot = path.join(outputRoot, workDirectory);
    const sourceRoot = path.join(workRoot, 'sherpa-onnx-1.12.35');
    const patchedMarker = path.join(sourceRoot, '.aasc-shared-patched');
    await fs.promises.mkdir(workRoot, { recursive: true });
    let previousFingerprint;
    try { previousFingerprint = await fs.promises.readFile(patchedMarker, 'utf8'); } catch (_) { /* 首次准备 */ }
    if (previousFingerprint !== fingerprint) {
        await run('tar', ['-xf', archivePath, '-C', workRoot]);
        await patchSourceTree(sourceRoot, nativeRoot);
        await fs.promises.writeFile(patchedMarker, fingerprint);
    }
    const ortRoot = path.join(workRoot, 'base-aar');
    await fs.promises.mkdir(ortRoot, { recursive: true });
    await run('unzip', ['-oq', baseAar, 'jni/arm64-v8a/libonnxruntime.so', '-d', ortRoot]);
    // 只提取同版本依赖包的平台无关头文件；运行库始终使用原 AAR 内的 Android arm64 文件。
    const headersArchive = path.join(outputRoot, 'onnxruntime-headers-1.23.2.zip');
    let headersValid = false;
    try { headersValid = sha256(await fs.promises.readFile(headersArchive)) === ORT_HEADERS_SHA256; } catch (_) { /* 首次准备 */ }
    if (!headersValid) {
        const temporary = `${headersArchive}.download-${process.pid}`;
        await run('curl', ['-fLsS', '--retry', '2', '--connect-timeout', '15', '--max-time', '180',
            `https://github.com/csukuangfj/onnxruntime-libs/releases/download/v1.23.2/${ORT_ARCHIVE}.zip`, '-o', temporary]);
        if (sha256(await fs.promises.readFile(temporary)) !== ORT_HEADERS_SHA256) throw new Error('ORT 头文件依赖包 SHA-256 不匹配');
        await fs.promises.rename(temporary, headersArchive);
    }
    const headersRoot = path.join(outputRoot, 'ort-headers');
    await fs.promises.mkdir(headersRoot, { recursive: true });
    await run('unzip', ['-oq', headersArchive, `${ORT_ARCHIVE}/include/*`, '-d', headersRoot]);
    const cmakeRoot = path.join(workRoot, 'cmake');
    const common = [
        '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF',
        `-DCMAKE_TOOLCHAIN_FILE=${path.join(ndkRoot, 'build/cmake/android.toolchain.cmake')}`,
        '-DANDROID_ABI=arm64-v8a', '-DANDROID_PLATFORM=android-26', '-DANDROID_STL=c++_static',
        '-DSHERPA_ONNX_ENABLE_JNI=ON', '-DSHERPA_ONNX_ENABLE_C_API=OFF',
        '-DSHERPA_ONNX_ENABLE_BINARY=OFF', '-DSHERPA_ONNX_BUILD_C_API_EXAMPLES=OFF',
        '-DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF', '-DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF'
    ];
    console.log('准备 ASR 共享权重原生库：固定源码与依赖校验后编译（不构建 APK）');
    const includeRoot = path.join(headersRoot, ORT_ARCHIVE, 'include');
    const environment = { ...process.env, SHERPA_ONNXRUNTIME_INCLUDE_DIR: includeRoot,
        SHERPA_ONNXRUNTIME_LIB_DIR: path.join(ortRoot, 'jni/arm64-v8a') };
    await run('cmake', ['-S', sourceRoot, '-B', cmakeRoot, ...common, '-DSHERPA_ONNX_USE_PRE_INSTALLED_ONNXRUNTIME_IF_AVAILABLE=ON'], environment);
    const jobs = String(Math.max(1, Math.min(4, Number(process.env.AASC_ASR_BUILD_JOBS) || 2)));
    await run('cmake', ['--build', cmakeRoot, '--target', 'sherpa-onnx-jni', '--parallel', jobs], environment);
    const jniFile = path.join(cmakeRoot, 'lib/libsherpa-onnx-jni.so');
    await fs.promises.access(jniFile);
    await run(path.join(ndkRoot, 'toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip'), ['--strip-debug', jniFile]);
    const packageRoot = path.join(workRoot, 'aar');
    await fs.promises.mkdir(packageRoot, { recursive: true });
    await run('unzip', ['-oq', baseAar, '-d', packageRoot]);
    await fs.promises.copyFile(jniFile, path.join(packageRoot, 'jni/arm64-v8a/libsherpa-onnx-jni.so'));
    const temporaryAar = path.join(workRoot, `sherpa-onnx-aasc-shared-${process.pid}.aar`);
    await execFileAsync('zip', ['-qr', temporaryAar, '.'], { cwd: packageRoot });
    const artifactBytes = await fs.promises.readFile(temporaryAar);
    await fs.promises.rename(temporaryAar, path.join(outputRoot, 'sherpa-onnx-aasc-shared.aar'));
    const manifest = { schemaVersion: 1, fingerprint, sourceRevision: SHERPA_REVISION,
        sourceSha256: SOURCE_SHA256, baseAarSha256: BASE_AAR_SHA256, abi: 'arm64-v8a',
        aarSha256: sha256(artifactBytes), jniSha256: sha256(await fs.promises.readFile(jniFile)) };
    await fs.promises.writeFile(path.join(outputRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return path.join(outputRoot, 'sherpa-onnx-aasc-shared.aar');
}

module.exports = { prepareAndroidAsrShared, patchSenseVoice, replaceExactlyOnce, isValidArtifact, SHERPA_REVISION };

if (require.main === module) {
    prepareAndroidAsrShared({ verbose: process.argv.includes('--verbose') })
        .then(artifact => console.log(`ASR 共享权重 AAR 已准备：${artifact}`))
        .catch(error => { console.error(error.message); process.exitCode = 1; });
}
