'use strict';
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const repository = path.resolve(__dirname, '../..');
const model = require('./model-manifest.json');
async function hashFile(file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}
/** 先验证所有输入，再更新受管assets；不接纳来源目录中的额外文件或符号链接。 */
async function stageModel(source, destination, descriptor = model) {
    for (const item of descriptor.files) {
        if (!/^[a-zA-Z0-9_.-]+$/.test(item.name) || ['.', '..'].includes(item.name)) throw new Error('模型文件名非法');
        const file = path.join(source, item.name);
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size !== item.size || await hashFile(file) !== item.sha256) throw new Error(`模型校验失败：${item.name}`);
    }
    await fs.mkdir(path.join(destination, 'model'), { recursive: true });
    for (const item of descriptor.files) {
        await fs.copyFile(path.join(source, item.name), path.join(destination, 'model', item.name));
    }
    await fs.writeFile(path.join(destination, 'model-manifest.json'), JSON.stringify(descriptor, null, 2) + '\n');
}
async function run(command, args) {
    await new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: repository, stdio: 'inherit', env: { ...process.env, ANDROID_HOME: process.env.ANDROID_HOME || '/opt/android-sdk' }
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command}退出码${code}`)));
    });
}
async function main() {
    await run('npm', ['run', 'prepare:mnnllm-android']);
    const source = process.env.AASC_MNN_TEST_MODEL_DIR || path.join(repository, 'res/models/llm', model.directory);
    console.log('[mnn-test] 校验并准备内置Qwen3.5 0.8B模型');
    await stageModel(source, path.join(__dirname, 'build/generated/model-assets'));
    await fs.copyFile(path.join(repository, '3rd/android-mnnllm-prebuilt/d407447ed56c4121a11ccbd266dc184ca1ead0c2/LICENSE.txt'),
        path.join(__dirname, 'build/generated/model-assets/MNN-LICENSE.txt'));
    const gradle = path.join(repository, 'src/apps/android-display/gradlew');
    await run(gradle, ['-p', __dirname, ':app:testDebugUnitTest', ':app:assembleDebug', ':app:assembleDebugAndroidTest', '--no-daemon']);
    const apk = path.join(__dirname, 'app/build/outputs/apk/debug/app-debug.apk');
    const sdk = process.env.ANDROID_HOME || '/opt/android-sdk';
    const aapt = path.join(sdk, 'build-tools/35.0.0/aapt');
    const badging = execFileSync(aapt, ['dump', 'badging', apk], { encoding: 'utf8' });
    if (!badging.includes("package: name='com.aasc.mnntest'") || !badging.includes("native-code: 'arm64-v8a'")) throw new Error('APK包名或ABI不正确');
    execFileSync(path.join(sdk, 'build-tools/35.0.0/apksigner'), ['verify', apk], { stdio: 'inherit' });
    // 独立检查包内实际模型字节，防止旧assets或打包路径错误被源目录校验掩盖。
    const verifyZip = `import zipfile,json,hashlib,sys
manifest=json.load(open(sys.argv[2]))
with zipfile.ZipFile(sys.argv[1]) as z:
 for f in manifest['files']:
  name='assets/model/'+f['name']; info=z.getinfo(name)
  assert info.file_size==f['size'],name
  h=hashlib.sha256()
  with z.open(name) as stream:
   for chunk in iter(lambda:stream.read(1048576),b''): h.update(chunk)
  assert h.hexdigest()==f['sha256'],name
 assert json.loads(z.read('assets/model-manifest.json'))==manifest
print('APK内9个模型文件大小/SHA-256校验通过')`;
    execFileSync('python3', ['-c', verifyZip, apk, path.join(__dirname, 'model-manifest.json')], { stdio: 'inherit' });
    const output = path.join(__dirname, 'output/aasc-mnn-qwen35-test.apk');
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.copyFile(apk, output);
    const manifest = {
        applicationId: 'com.aasc.mnntest', versionCode: 1, versionName: '1.0.0', modelId: model.modelId,
        modelRevision: model.revision, apk: path.basename(output), size: (await fs.stat(output)).size,
        sha256: await hashFile(output), modelFilesVerified: model.files.length,
        sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim(),
        sourceDirty: Boolean(execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: repository, encoding: 'utf8' }).trim())
    };
    await fs.writeFile(path.join(__dirname, 'output/build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(JSON.stringify(manifest, null, 2));
}
if (require.main === module) main().catch(error => { console.error(`[mnn-test] ${error.stack}`); process.exitCode = 1; });
module.exports = { stageModel, hashFile };
