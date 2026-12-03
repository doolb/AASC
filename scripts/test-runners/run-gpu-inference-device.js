'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID, createHash } = require('node:crypto');
const { normalizeAudioInput } = require('../../src/external/asr/audio-input');
const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '../..');
const serial = process.env.AASC_TEST_DEVICE || '192.168.1.6:5555';

async function adb(args) {
    const result = await execFileAsync('adb', ['-s', serial, ...args], { maxBuffer: 8 * 1024 * 1024 });
    return result.stdout;
}
async function main() {
    const apk = process.env.AASC_TEST_APK || path.join(root, 'src/apps/android-display/app/build/outputs/apk/debug/app-debug.apk');
    const testApk = path.join(root, 'src/apps/android-display/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk');
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(apk)) hash.update(chunk);
    const apkSha256 = hash.digest('hex');
    // Android 9的流式install偶发停住，使用ADB自身的推送后本机安装流程。
    await adb(['install', '--no-streaming', '-r', apk]);
    await adb(['install', '--no-streaming', '-r', testApk]);
    const installedPath = (await adb(['shell', 'pm', 'path', 'com.aasc.display'])).trim().replace(/^package:/, '');
    if (!/^\/data\/app\/[A-Za-z0-9_/+=.~\-]+\/base\.apk$/.test(installedPath)) throw new Error('已安装APK路径无效');
    if (!(await adb(['shell', 'sha256sum', installedPath])).startsWith(apkSha256)) throw new Error('真机已安装APK摘要与测试输入不一致');
    // 真机验收保持当前应用所在屏幕，三星DeX不能使用会启动默认屏进程的Instrumentation入口。
    const stacks = await adb(['shell', 'am', 'stack', 'list']);
    let activeDisplay = '0', testDisplay = process.env.AASC_TEST_DISPLAY || null;
    for (const line of stacks.split('\n')) {
        const match = /displayId=(\d+)/.exec(line); if (match) activeDisplay = match[1];
        if (/taskId=.*com\.aasc\.display\/(?:\.MainActivity|com\.aasc\.display\.MainActivity)/.test(line)) {
            testDisplay ??= activeDisplay; break;
        }
    }
    testDisplay ??= '2';
    await adb(['shell', 'am', 'start', '-W', '--display', testDisplay, '-n', 'com.aasc.display/.MainActivity']);
    await new Promise(resolve => setTimeout(resolve, 2500));
    const { samples } = await normalizeAudioInput(path.join(root, 'res/models/sensevoice/test_wavs/你好，小爱.wav'));
    const pcm = Buffer.alloc(samples.length * 2);
    for (let i = 0; i < samples.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), i * 2);
    await new Promise((resolve, reject) => {
        const child = spawn('adb', ['-s', serial, 'shell', 'run-as', 'com.aasc.display', 'sh', '-c',
            "'mkdir -p files/gpu-test && cat > files/gpu-test/audio.pcm'"], { stdio: ['pipe', 'pipe', 'pipe'] });
        let error = ''; child.stderr.on('data', value => { error += value; });
        child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(error)));
        child.stdin.end(pcm);
    });
    const runId = randomUUID();
    await adb(['shell', 'am', 'start', '-W', '--display', testDisplay, '-n',
        'com.aasc.display/.GpuInferenceTestActivity', '--es', 'runId', runId]);
    let report;
    const deadline = Date.now() + 15 * 60 * 1000;
    let completed = 0;
    try {
        while (Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            try {
                const json = await adb(['exec-out', 'run-as', 'com.aasc.display', 'cat', 'files/gpu-test/report.json']);
                const current = JSON.parse(json);
                if (current.runId !== runId) continue;
                for (const result of current.results.slice(completed)) console.log(JSON.stringify(result));
                completed = current.results.length;
                if (current.finished) { report = current; break; }
            } catch (error) { if (process.env.AASC_TEST_VERBOSE) console.warn(error.message); }
        }
    } finally {
        // 测试使用临时内存声纹库和全局引擎，重启后由服务器重发真实权威配置/声纹库。
        await adb(['shell', 'am', 'force-stop', 'com.aasc.display']);
        await adb(['shell', 'am', 'start', '-W', '--display', testDisplay, '-n', 'com.aasc.display/.MainActivity']);
    }
    if (!report) throw new Error('DeX真机测试未完成，请检查GPU原生崩溃日志和设备报告');
    report.apkSha256 = apkSha256;
    const destination = path.join(root, 'build/gpu-inference-device-results.json');
    await fs.promises.writeFile(destination, JSON.stringify(report, null, 2));
    if (report.results.length < 11 || report.results.some(result => result.ok !== true)) throw new Error(`真机测试未全部通过，见${destination}`);
    console.log(`真机测试全部通过：${report.results.length}项，设备${report.device}`);
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main };
