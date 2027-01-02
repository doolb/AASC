'use strict';

function supportsDesktopLlm({ platform, arch }, android) {
    return !android && arch === 'x64' && ['linux', 'win32'].includes(platform);
}

// 对应docs/spec/server-llm-media-search.md：保存成功后发布权威值。
function createServerLlmConfig({ config, isControl, broadcast, changed, getStatus, supported = true }) {
    const snapshot = (extra = {}) => {
        const enabled = supported && config.get('llm.desktopGpuEnabled', false) === true;
        // 网关释放时路由器保留最后一次设备信息，断开后不再显示为就绪。
        const current = enabled ? getStatus?.() : null;
        const status = current?.connected === false ? null : current;
        return { type: 'serverLlmConfig', supported, enabled,
            state: enabled ? status?.state || 'not_ready' : 'disabled',
            device: status?.device, backend: status?.backend, localMemoryMiB: status?.localMemoryMiB,
            kernel: status?.state === 'ready' ? status.kernel : undefined,
            filename: status?.filename, attempt: status?.attempt,
            completedBytes: status?.completedBytes, totalBytes: status?.totalBytes,
            loadError: status?.error || undefined, ...extra };
    };
    return {
        snapshot,
        async handle(data, ws) {
            if (!['getServerLlmConfig', 'setServerLlmConfig'].includes(data.type)) return false;
            if (!isControl(ws)) return true;
            if (data.type === 'getServerLlmConfig') { ws.send(JSON.stringify(snapshot())); return true; }
            try {
                if (typeof data.enabled !== 'boolean') throw new Error('LLM开关必须为布尔值');
                if (data.enabled && !supported) throw new Error('此服务端不支持本机GPU LLM');
                if (config.set('llm.desktopGpuEnabled', data.enabled) === false) throw new Error('LLM配置保存失败');
                await changed(data.enabled);
                broadcast(snapshot({ requestId: data.requestId }));
            } catch (error) { ws.send(JSON.stringify(snapshot({ requestId: data.requestId, error: error.message }))); }
            return true;
        }
    };
}
module.exports = { createServerLlmConfig, supportsDesktopLlm };
