const path = require('node:path');
const { DesktopGpuClient } = require('../gpu/desktop-gpu-client');
const audio = require('./audio-input');

// 正式桌面ASR只使用硬件GPU，历史embedded/isolated字段不再决定模型后端。
class GpuAsr {
    constructor(options = {}) {
        const root = process.env.AASC_PROJECT_ROOT || path.resolve(__dirname, '../../..');
        const modelDir = options.modelDir || path.join(root, 'res/models/sensevoice');
        this.language = options.languageMode || 'auto';
        this.client = new DesktopGpuClient({ kind: 'asr', executable: options.executable,
            maxQueueLength: options.maxQueueLength || 8,
            timeoutMs: options.isolateProcess?.requestTimeoutMs || 60000,
            init: { kind: 'asr', model: path.join(modelDir, 'model.int8.onnx'), tokens: path.join(modelDir, 'tokens.txt'),
                backend: options.backend || 'vulkan-compute-fp32', smooth: options.smooth === true } });
        this.client.start().catch(error => console.error('[ASR GPU] ' + error.message));
    }
    isReady() { return this.client.isReady(); }
    snapshot() { return this.client.snapshot(); }
    async recognize(input) {
        const { samples } = await audio.normalizeAudioInput(input);
        const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
        const result = await this.client.request({ type: 'recognize', samples: bytes.toString('base64'), language: this.language });
        return result.text || '';
    }
    destroy() { this.client.destroy(); }
}
let instance = null;
function init(options = {}) { if (!instance) instance = new GpuAsr(options); return instance; }
function reset(options = {}) { instance?.destroy(); instance = null; return init(options); }
function recognize(input) { return instance ? instance.recognize(input) : Promise.reject(new Error('ASR GPU未初始化')); }
module.exports = { GpuAsr, init, reset, recognize, isReady: () => instance?.isReady() === true,
    destroy: () => { instance?.destroy(); instance = null; },
    getMode: () => 'gpu', snapshot: () => instance?.snapshot() || { ready: false },
    readWavFileFromPath: audio.readWavFileFromPath, readWavFileFromBuffer: audio.readWavFileFromBuffer };
