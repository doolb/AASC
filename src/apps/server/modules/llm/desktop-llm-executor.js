'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DesktopGpuClient } = require('../../../../external/gpu/desktop-gpu-client');

const LOCAL_GPU_ID = 'server-gpu';
const MODEL_ID = 'qwen3.5-0.8b-claude-opus-distilled-mnn';

// 复用网关已有llm.request/chunk/completed协议，原生执行器不另开HTTP端口。
class DesktopLlmExecutor {
    constructor({ modelDirectory, emit, timeoutMs = 120000, maxQueueLength = 16, executable, kernel = 'auto', profileEnabled = false }) {
        this.emit = emit;
        // 热更新代码目录可只读；默认临时文件属于稳定数据根，避免依赖系统/tmp配额。
        const dataRoot = process.env.AASC_PROJECT_ROOT || path.resolve(__dirname, "../../../../..");
        this.temporaryRoot = process.env.TMPDIR || path.join(dataRoot, "tmp/gpu-inference");
        this.running = new Set();
        this.cancelled = new Set();
        this.started = false;
        this.recoveryAttempts = 0;
        this.recoveryTimer = null;
        this.kernel = kernel;
        this.profileEnabled = profileEnabled === true;
        this.client = new DesktopGpuClient({ kind: 'llm', executable, timeoutMs, maxQueueLength,
            init: { configPath: path.join(modelDirectory, 'config.json'), kernel: this.kernel, profileEnabled: this.profileEnabled } });
        this.client.on('status', status => {
            if (status.ready) { this.recoveryAttempts = 0; clearTimeout(this.recoveryTimer); this.recoveryTimer = null; }
            if (!status.ready && status.error && this.started && !this.client.destroyed && !this.recoveryTimer && this.recoveryAttempts < 2) {
                this.recoveryTimer = setTimeout(() => {
                    this.recoveryTimer = null; this.recoveryAttempts++;
                    void this.client.start().catch(() => {});
                }, 1000);
                this.recoveryTimer.unref();
            }
            this.emit({ type: 'llm.status', status: {
            supported: true, ready: status.ready, selectedModelId: MODEL_ID, loadedModelId: status.ready ? MODEL_ID : null,
            connected: !this.client.destroyed,
            state: status.ready ? 'ready' : 'not_ready', error: status.error, engine: 'qwen-vulkan+vision-vulkan',
            backend: status.backend, device: status.device, localMemoryMiB: status.localMemoryMiB,
            kernel: status.ready ? status.kernel : undefined,
            requestedKernel: status.ready ? status.requestedKernel : undefined,
            fallbackReason: status.ready ? status.fallbackReason : undefined,
            driverVersion: status.ready ? status.driverVersion : undefined,
            vulkanVersion: status.ready ? status.vulkanVersion : undefined,
            subgroupSize: status.ready ? status.subgroupSize : undefined,
            memorySummary: status.ready ? status.memorySummary : undefined,
            allocatedDeviceMiB: status.ready ? status.allocatedDeviceMiB : undefined,
            modelLoadMs: status.ready ? status.modelLoadMs : undefined,
            timestampSupported: status.ready ? status.timestampSupported : undefined,
            profileEnabled: status.ready ? status.profileEnabled : undefined,
            activeRequests: status.activeRequests, queueDepth: status.queueDepth
            } });
        });
    }
    start() { this.started = true; return this.client.start(); }
    send(message) {
        if (message.type === 'llm.cancel') {
            if (this.running.has(message.requestId)) this.cancelled.add(message.requestId);
            this.client.cancel(message.requestId); return true;
        }
        if (message.type !== 'llm.request') return false;
        this.running.add(message.requestId);
        void this.execute(message);
        return true;
    }
    async execute(message) {
        let directory;
        try {
            if (message.modelId !== MODEL_ID) throw new Error('桌面GPU未加载请求模型');
            await fs.promises.mkdir(this.temporaryRoot, { recursive: true });
            directory = await fs.promises.mkdtemp(path.join(this.temporaryRoot, 'request-'));
            let imageCount = 0;
            const content = async value => {
                if (typeof value === 'string') {
                    // 原生Omni识别本地图片标签；网络文本不得借此读取任意本机文件。
                    if (/<\/?(?:img|audio|video)>/iu.test(value)) throw new Error('请通过标准图片字段上传图片');
                    return value;
                }
                if (!Array.isArray(value)) return '';
                const parts = [];
                for (const part of value) {
                    if (['text', 'input_text', 'output_text'].includes(part.type)) { parts.push(await content(part.text)); continue; }
                    if (!['image_url', 'input_image'].includes(part.type)) throw new Error('本机GPU不支持该内容类型');
                    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
                    const match = /^data:(image\/(?:png|jpe?g|webp));base64,([A-Za-z0-9+/]+={0,2})$/iu.exec(url || '');
                    if (!match || ++imageCount > 4) throw new Error('图片数据或数量无效');
                    const bytes = Buffer.from(match[2], 'base64');
                    if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw new Error('图片大小无效');
                    const file = path.join(directory, `${imageCount}.${match[1].split('/')[1]}`);
                    await fs.promises.writeFile(file, bytes);
                    // Windows 路径在模板展开后仍需保持完整，统一使用正斜杠。
                    parts.push(`<img>${file.split(path.sep).join('/')}</img>`);
                }
                return parts.join('\n');
            };
            const payload = message.payload;
            let messages = payload.messages;
            if (message.protocol === 'responses') {
                const input = payload.input;
                messages = typeof input === 'string' ? [{ role: 'user', content: input }]
                    : input.map(item => typeof item === 'string' ? { role: 'user', content: item }
                        : item.role ? item : { role: 'user', content: [item] });
                if (typeof payload.instructions === 'string') messages = [{ role: 'system', content: payload.instructions }, ...messages];
            }
            const normalized = [];
            for (const item of messages || []) {
                const text = await content(item.content);
                if (text.length > 1048576) throw new Error('输入文本过长');
                normalized.push({ role: item.role || 'user', content: text });
            }
            const maximum = payload.max_completion_tokens ?? payload.max_output_tokens ?? payload.max_tokens ?? 4096;
            if (!Number.isInteger(maximum) || maximum < 1 || maximum > 131072) throw new Error('输出token预算必须为1到131072');
            if (this.cancelled.has(message.requestId)) throw new Error('请求已取消');
            const requestBody = { messages: normalized, maxTokens: maximum, thinking: payload.enable_thinking !== false };
            if (typeof payload.temperature === 'number' && Number.isFinite(payload.temperature) && payload.temperature >= 0) {
                requestBody.temperature = payload.temperature;
            }
            if (typeof payload.top_p === 'number' && Number.isFinite(payload.top_p) && payload.top_p > 0 && payload.top_p <= 1) {
                requestBody.topP = payload.top_p;
            }
            if (Number.isInteger(payload.top_k) && payload.top_k >= 1 && payload.top_k <= 128) {
                requestBody.topK = payload.top_k;
            }
            if (Number.isSafeInteger(payload.seed)) {
                requestBody.seed = payload.seed;
            }
            if (typeof payload.profile === 'boolean') {
                requestBody.profile = payload.profile;
            }
            const result = await this.client.request(requestBody, {
                id: message.requestId,
                onChunk: text => this.emit({ type: 'llm.chunk', requestId: message.requestId, text })
            });
            this.emit({ type: 'llm.completed', requestId: message.requestId, text: result.text, usage: result.usage, metrics: result.metrics });
        } catch (error) {
            this.emit({ type: 'llm.error', requestId: message.requestId, error: error.message, code: 'DESKTOP_GPU_INFERENCE_FAILED' });
        } finally {
            this.running.delete(message.requestId);
            this.cancelled.delete(message.requestId);
            if (directory) await fs.promises.rm(directory, { recursive: true, force: true });
        }
    }
    destroy() { this.started = false; clearTimeout(this.recoveryTimer); this.recoveryTimer = null; this.client.destroy(); }
}
module.exports = { DesktopLlmExecutor, LOCAL_GPU_ID, MODEL_ID };
