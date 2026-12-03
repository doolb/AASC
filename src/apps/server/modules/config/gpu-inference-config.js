'use strict';

const BACKENDS = Object.freeze(['opengl-mrt4-fp16', 'vulkan-mrt4-fp16']);
const KINDS = Object.freeze(['asr', 'voiceprint']);

function defaults() {
    return Object.fromEntries(KINDS.map(kind => [kind, { backend: BACKENDS[0], smooth: false }]));
}

// 历史配置缺字段时补默认值；网络写入则严格验证，避免多个控制端各自猜测生效值。
function normalize(value) {
    const result = defaults();
    for (const kind of KINDS) {
        const option = value?.[kind];
        if (BACKENDS.includes(option?.backend)) result[kind].backend = option.backend;
        if (typeof option?.smooth === 'boolean') result[kind].smooth = option.smooth;
    }
    return result;
}

function validate(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('GPU 配置必须是对象');
    for (const kind of KINDS) {
        const option = value[kind];
        if (!option || !BACKENDS.includes(option.backend)) throw new Error(`${kind} GPU 后端无效`);
        if (typeof option.smooth !== 'boolean') throw new Error(`${kind} 防卡顿必须是布尔值`);
    }
    return normalize(value);
}

function createGpuInferenceConfig({ config, broadcast, apply = () => {} }) {
    const snapshot = extra => ({ type: 'gpuInferenceConfig', config: normalize(config.get('gpuInference')), ...extra });
    async function handle(data, ws) {
        if (data?.type === 'getGpuInferenceConfig') {
            ws.send(JSON.stringify(snapshot()));
            return true;
        }
        if (data?.type !== 'setGpuInferenceConfig') return false;
        try {
            const next = validate(data.config);
            if (config.set('gpuInference', next) === false) throw new Error('GPU 配置保存失败');
            broadcast(snapshot({ success: true }));
            // 配置已持久化时，以权威值为准；执行器应用失败通过运行状态单独报告。
            await apply(next);
        } catch (error) {
            ws.send(JSON.stringify(snapshot({ success: false, error: error.message })));
        }
        return true;
    }
    return { snapshot, handle };
}

module.exports = { BACKENDS, defaults, normalize, validate, createGpuInferenceConfig };
