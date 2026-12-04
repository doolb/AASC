'use strict';

// 对应docs/spec/server-llm-media-search.md：保存成功后发布权威值。
function createServerLlmConfig({ config, isControl, broadcast, changed, getStatus, supported = true }) {
    const snapshot = (extra = {}) => ({ type: 'serverLlmConfig', enabled: config.get('llm.desktopGpuEnabled', false) === true,
        supported, state: config.get('llm.desktopGpuEnabled', false) === true ? getStatus?.()?.state || 'not_ready' : 'disabled', ...extra });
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
module.exports = { createServerLlmConfig };
