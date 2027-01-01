'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const { DesktopGpuClient } = require('../../src/external/gpu/desktop-gpu-client');
const { DesktopLlmExecutor, MODEL_ID } = require('../../src/apps/server/modules/llm/desktop-llm-executor');
const { normalizeAudioInput } = require('../../src/external/asr/audio-input');
const root = path.resolve(__dirname, '../..');

// 自足的纯色PNG用例，颜色答案可确定，不依赖网络图片或用户资料。
function colorPng(red, green, blue, width = 128, height = 128) {
    const crc = data => {
        let value = -1;
        for (const byte of data) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1)); }
        return (value ^ -1) >>> 0;
    };
    const chunk = (name, data) => {
        const content = Buffer.concat([Buffer.from(name), data]); const header = Buffer.alloc(4); header.writeUInt32BE(data.length);
        const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(content)); return Buffer.concat([header, content, tail]);
    };
    const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
    const stride = width * 3 + 1, rows = Buffer.alloc(height * stride);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = y * stride + x * 3 + 1; rows[i] = red; rows[i + 1] = green; rows[i + 2] = blue;
    }
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
async function main() {
    const results = [];
    const record = async (name, operation) => {
        const started = performance.now();
        try { const data = await operation(); const row = { name, ok: true, milliseconds: performance.now() - started, ...data }; results.push(row); console.log(JSON.stringify(row)); }
        catch (error) { results.push({ name, ok: false, error: error.message }); console.error(name, error.message); }
    };
    const windows = process.platform === 'win32';
    const llmOnly = windows || process.argv.includes('--llm-only');
    if (windows && process.argv.includes('--audio-only')) throw new Error('Windows 暂无本机 GPU 音频执行器');
    const executable = kind => {
        if (!process.argv.includes('--build')) return undefined;
        if (windows) return path.join(root, 'build/desktop-gpu-win32/bin/aasc-llm-worker.exe');
        return path.join(root, 'build/desktop-gpu/bin', kind === 'llm' ? 'aasc-llm-worker' : 'aasc-audio-worker');
    };
    const audio = llmOnly ? null : await normalizeAudioInput(path.join(root, 'res/models/sensevoice/test_wavs/你好，小爱.wav'));
    const pcm = audio && Buffer.from(audio.samples.buffer, audio.samples.byteOffset, audio.samples.byteLength).toString('base64');
    const embeddings = [];
    for (const backend of llmOnly ? [] : ['vulkan-compute-fp32', 'opengl-mrt4-fp16', 'vulkan-mrt4-fp16']) {
        for (const kind of ['asr', 'voiceprint']) await record(`${kind} ${backend}`, async () => {
            const client = new DesktopGpuClient({ kind, executable: executable(kind), timeoutMs: 180000,
                init: { kind, backend, smooth: false, model: path.join(root, kind === 'asr' ? 'res/models/sensevoice/model.int8.onnx' : 'res/models/voiceprint/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx'),
                    tokens: path.join(root, 'res/models/sensevoice/tokens.txt') } });
            try {
                const status = await client.start(); const result = await client.request({ samples: pcm, language: 'zh' });
                if (kind === 'asr') { assert.match(result.text, /你好.*小爱/); return { ...status, text: result.text }; }
                assert.equal(result.embedding.length, 512); assert.ok(result.embedding.every(Number.isFinite));
                let cosine = 1;
                if (embeddings.length) {
                    const original = embeddings[0]; let a = 0, b = 0, dot = 0;
                    result.embedding.forEach((value, i) => { dot += value * original[i]; a += value * value; b += original[i] * original[i]; });
                    cosine = dot / Math.sqrt(a * b); assert.ok(cosine > 0.99);
                }
                embeddings.push(result.embedding); return { ...status, dim: 512, cosine };
            } finally { client.destroy(); }
        });
    }
    if (!process.argv.includes('--audio-only')) {
        let finish;
        const executor = new DesktopLlmExecutor({ modelDirectory: path.join(root, 'res/models/llm', MODEL_ID), executable: executable('llm'), timeoutMs: 180000,
            emit: message => { if (['llm.completed', 'llm.error'].includes(message.type)) finish?.(message); } });
        try {
            const status = await executor.start();
            await record('桌面 LLM 实际显卡', async () => {
                if (process.argv.includes('--expect-nvidia')) assert.match(status.device, /nvidia/i);
                return status;
            });
            const generate = content => new Promise((resolve, reject) => {
                finish = message => message.type === 'llm.error' ? reject(new Error(message.error)) : resolve(message);
                executor.send({ type: 'llm.request', requestId: `host-${Date.now()}`, modelId: MODEL_ID, protocol: 'chat.completions',
                    payload: { messages: [{ role: 'user', content }], max_tokens: 160, enable_thinking: false } });
            });
            await record('桌面GPU中文文本', async () => { const result = await generate('1+1等于几？只回答答案。'); assert.match(result.text, /2|二|两/); return result; });
            for (const [name, rgb, expected] of [['红', [255, 0, 0], /红|red/i], ['蓝', [0, 0, 255], /蓝|blue/i]]) {
                await record(`桌面GPU识别${name}色图片`, async () => {
                    const result = await generate([{ type: 'image_url', image_url: { url: `data:image/png;base64,${colorPng(...rgb).toString('base64')}` } },
                        { type: 'text', text: '图片主要是什么颜色？只回答颜色。' }]);
                    assert.match(result.text, expected); return result;
                });
            }
            for (const [name, width, height, rgb, expected] of [
                ['横图', 640, 360, [255, 0, 0], /红|red/i],
                ['竖图', 360, 640, [0, 0, 255], /蓝|blue/i]
            ]) {
                await record(`桌面GPU原比例${name}`, async () => {
                    const result = await generate([{ type: 'image_url', image_url: { url: `data:image/png;base64,${colorPng(...rgb, width, height).toString('base64')}` } },
                        { type: 'text', text: '图片主要是什么颜色？只回答颜色。' }]);
                    assert.match(result.text, expected);
                    const [gridWidth, gridHeight] = result.metrics.imageGrids[0];
                    assert.equal(gridWidth > gridHeight, width > height);
                    assert.ok(gridWidth * gridHeight <= 169);
                    assert.ok(result.metrics.nextPosition < result.usage.prompt_tokens);
                    return result;
                });
            }
            await record('桌面GPU WebP原图', async () => {
                // 固定无损 WebP 样本为左红右蓝，独立于系统图片编码工具。
                const sample = 'UklGRjQAAABXRUJQVlA4TCgAAAAvf8JZAA8Q87//8x8OyIQh9C/tJ8Ai+j8Bnc0s//Ef//Ef//Ef/90A';
                const result = await generate([{ type: 'image_url', image_url: { url: `data:image/webp;base64,${sample}` } },
                    { type: 'text', text: '图片主要有什么颜色？' }]);
                assert.match(result.text, /红|蓝|red|blue/i);
                assert.ok(result.metrics.imageGrids[0][0] > result.metrics.imageGrids[0][1]);
                return result;
            });
            await record('桌面GPU多图及位置累计', async () => {
                const red = `data:image/png;base64,${colorPng(255, 0, 0, 640, 360).toString('base64')}`;
                const blue = `data:image/png;base64,${colorPng(0, 0, 255, 360, 640).toString('base64')}`;
                const result = await generate([{ type: 'image_url', image_url: { url: red } },
                    { type: 'image_url', image_url: { url: blue } },
                    { type: 'text', text: '这两张图片有什么颜色？' }]);
                assert.equal(result.metrics.imageGrids.length, 2);
                assert.ok(result.metrics.imageGrids[0][0] > result.metrics.imageGrids[0][1]);
                assert.ok(result.metrics.imageGrids[1][0] < result.metrics.imageGrids[1][1]);
                assert.ok(result.metrics.nextPosition < result.usage.prompt_tokens);
                assert.match(result.text, /红|蓝|red|blue/i);
                return result;
            });
            await record('损坏WebP明确报错且GPU可恢复', async () => {
                const bad = Buffer.from('RIFFxxxxWEBPbad-data').toString('base64');
                await assert.rejects(generate([{ type: 'image_url', image_url: { url: `data:image/webp;base64,${bad}` } },
                    { type: 'text', text: '图片是什么？' }]), windows ? /Windows 图片解码失败|Windows RGBA 转换失败|图片尺寸无效/ : /WebP 图片数据或尺寸无效/);
                const result = await generate('1+1等于几？只回答答案。');
                assert.match(result.text, /2|二|两/);
                return { recovered: true };
            });
        } catch (error) { results.push({ name: '桌面GPU LLM准备', ok: false, error: error.message }); }
        finally { executor.destroy(); }
    }
    await fs.promises.mkdir(path.join(root, 'build'), { recursive: true });
    await fs.promises.writeFile(path.join(root, 'build/gpu-inference-host-results.json'), JSON.stringify({ date: new Date().toISOString(), results }, null, 2));
    if (results.some(result => !result.ok)) throw new Error('桌面真实GPU验收未全部通过');
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { colorPng, main };
