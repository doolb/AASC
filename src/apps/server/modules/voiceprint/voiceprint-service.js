const path = require('node:path');
const { DesktopGpuClient } = require('../../../../external/gpu/desktop-gpu-client');
const { normalizeAudioInput } = require('../../../../external/asr/audio-input');

let client = null;
function getClient() {
    if (!client) {
        const root = process.env.AASC_PROJECT_ROOT || path.resolve(__dirname, '../../../../..');
        client = new DesktopGpuClient({ kind: 'voiceprint', init: {
            kind: 'voiceprint', backend: 'vulkan-compute-fp32', smooth: false,
            model: path.join(root, 'res/models/voiceprint/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx')
        } });
    }
    return client;
}
async function extractEmbedding(input) {
    const { samples } = await normalizeAudioInput(input);
    const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    const result = await getClient().request({ type: 'extract', samples: bytes.toString('base64') });
    if (!Array.isArray(result.embedding) || result.embedding.length !== 512 || !result.embedding.every(Number.isFinite)) {
        throw new Error('GPU声纹向量无效');
    }
    return result.embedding;
}
function release() { client?.destroy(); client = null; }
module.exports = { extractEmbedding, release, dim: () => 512 };
