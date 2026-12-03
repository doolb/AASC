'use strict';

const BACKENDS = Object.freeze(['opengl-mrt4-fp16', 'vulkan-mrt4-fp16']);
const KINDS = Object.freeze(['asr', 'voiceprint']);

function defaults() {
    return { enabled: true, ...Object.fromEntries(KINDS.map(kind => [kind, { backend: BACKENDS[0], smooth: false }])) };
}

// 历史配置缺字段时补默认值；网络写入则严格验证，避免多个控制端各自猜测生效值。
function normalize(value, fallback = defaults()) {
    const result = defaults();
    result.enabled = typeof value?.enabled === 'boolean' ? value.enabled : fallback.enabled !== false;
    for (const kind of KINDS) {
        const option = value?.[kind] || fallback[kind];
        if (BACKENDS.includes(option?.backend)) result[kind].backend = option.backend;
        if (typeof option?.smooth === 'boolean') result[kind].smooth = option.smooth;
    }
    return result;
}

function validate(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('GPU 配置必须是对象');
    if (typeof value.enabled !== 'boolean') throw new Error('本机语音推理开关必须是布尔值');
    for (const kind of KINDS) {
        const option = value[kind];
        if (!option || !BACKENDS.includes(option.backend)) throw new Error(`${kind} GPU 后端无效`);
        if (typeof option.smooth !== 'boolean') throw new Error(`${kind} 防卡顿必须是布尔值`);
    }
    return normalize(value);
}

function createGpuInferenceConfig({ config, displays, isControl, persist, sendToDisplay, broadcast, changed = () => {} }) {
    function valueFor(display) {
        const legacy = normalize(config.get('gpuInference'));
        if (display?.state?.userCapabilities?.voiceRecognition === false) legacy.enabled = false;
        return normalize(display?.state?.gpuInference, legacy);
    }
    function snapshot(displayId, extra = {}) {
        return { type: 'gpuInferenceConfig', displayId, config: valueFor(displays.get(displayId)), ...extra };
    }
    function collection() {
        return { type: 'gpuInferenceConfigs', devices: [...displays.keys()].map(displayId => snapshot(displayId)) };
    }
    function initialize(displayId) {
        const display = displays.get(displayId);
        if (!display || display.state.gpuInference) return;
        const next = valueFor(display);
        if (persist(display, { gpuInference: next }, { requireSave: true }) === false) throw new Error('设备配置保存失败');
        display.state.gpuInference = next;
    }
    function save(displayId, next) {
        const display = displays.get(displayId);
        if (!display) throw new Error('设备不存在或已断开');
        const userCapabilities = { ...display.state.userCapabilities };
        // 用户开关只有一个权威值；运行ready仍由真实引擎状态上报，不伪造就绪。
        delete userCapabilities.voiceRecognition;
        if (persist(display, { gpuInference: next, userCapabilities }, { requireSave: true }) === false) throw new Error('设备配置保存失败');
        display.state.gpuInference = next;
        display.state.userCapabilities = userCapabilities;
        const message = snapshot(displayId, { success: true });
        sendToDisplay(displayId, message);
        broadcast(message);
        changed(displayId, next);
        return message;
    }
    async function handle(data, ws) {
        if (!['getGpuInferenceConfig', 'setGpuInferenceConfig'].includes(data?.type)) return false;
        if (!isControl(ws)) return true;
        const displayId = typeof data.displayId === 'string' ? data.displayId.trim() : '';
        if (data?.type === 'getGpuInferenceConfig') {
            ws.send(JSON.stringify(displayId ? snapshot(displayId) : collection()));
            return true;
        }
        try {
            if (!displayId) throw new Error('必须指定设备，不能全局修改移动语音配置');
            save(displayId, validate(data.config));
        } catch (error) {
            ws.send(JSON.stringify(snapshot(displayId, { success: false, error: error.message })));
        }
        return true;
    }
    return { snapshot, collection, initialize, handle, valueFor, save,
        isEnabled: display => valueFor(display).enabled === true };
}

module.exports = { BACKENDS, defaults, normalize, validate, createGpuInferenceConfig };
