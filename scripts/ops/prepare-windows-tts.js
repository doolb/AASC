'use strict';

// 独立出包，不把第三方目录、权重、机器路径或授权信息打进服务代码包。
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { hashFile } = require('../../src/apps/server/modules/llm/llm-model-download-service');

async function prepare() {
    const version = process.argv[2];
    if (!/^\d{8}-\d+$/.test(version || '')) throw new Error('请提供版本 YYYYMMDD-N');
    const out = path.resolve('release/offline-update/output/windows-tts', version);
    await fs.mkdir(out, { recursive: true });
    await fs.mkdir('tmp/ai', { recursive: true });
    const tmp = await fs.mkdtemp(path.resolve('tmp/ai/win-tts-build-'));
    try {
        const exe = 'aasc_tts_worker.exe';
        await promisify(execFile)('x86_64-w64-mingw32-g++', [
            '-std=c++17', '-O2', '-static', '-s', '-Wl,--no-insert-timestamp',
            '3rd/microsoft-tts-vulkan-test/aasc_tts_worker.cpp', '-o', path.join(tmp, exe)
        ], { env: { ...process.env, TEMP: tmp, TMPDIR: tmp, TMP: tmp } });
        const inputs = {
            [exe]: path.join(tmp, exe),
            'tts-cpu.cjs': '3rd/tts-server/tts-cpu.js',
            'manifest.json': '3rd/tts-server/models/pure-cpp/manifest.json',
            'weights.bin': '3rd/tts-server/models/pure-cpp/weights.bin'
        };
        const model = JSON.parse(await fs.readFile(inputs['manifest.json'], 'utf8'));
        if (model.format !== 'aasc-pure-cpp17' || model.weightsSha256 !== await hashFile(inputs['weights.bin'])) {
            throw new Error('权重包不匹配');
        }
        const files = [];
        for (const [name, source] of Object.entries(inputs)) {
            const file = path.join(out, name);
            await fs.copyFile(source, file);
            files.push({ name, size: (await fs.stat(file)).size, sha256: await hashFile(file) });
        }
        // 已发布语言包按项目固定摘要引用，避免重复上传或受可变在线清单影响。
        for (const name of ['2052.INI', 'MSTTSLocZhCN.dat', 'MSTTSLocEnUS.dat', 'ZhCN.address.dat', 'ZhCN.name.dat',
            'ZhCN.message.dat', 'ZhCN.mixlingual.dat', 'phones.txt', 'punc.txt']) {
            const file = path.join('res/models/tts', name);
            files.push({ name, language: true, size: (await fs.stat(file)).size, sha256: await hashFile(file) });
        }
        await fs.writeFile('src/apps/server/modules/tts/windows-tts-files.json', JSON.stringify({ version, files }, null, 2) + '\n');
        console.log(out, files.reduce((sum, file) => sum + file.size, 0));
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
}
prepare().catch(error => { console.error(error.message); process.exitCode = 1; });
