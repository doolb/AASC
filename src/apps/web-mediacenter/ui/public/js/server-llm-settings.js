'use strict';

// 对应docs/spec/server-llm-media-search.md；初始关闭，等待服务端权威配置。
window.ServerLlmSettings = {
    config: null,
    apply(value) {
        this.config = value;
        const input = document.getElementById('serverLlmEnabledCheck');
        if (!input) return;
        input.checked = value.enabled === true; input.disabled = value.supported !== true;
        input.onchange = () => {
            const socket = window.WebSocketManager?.ws;
            if (!socket || socket.readyState !== 1) { this.disconnect(); return; }
            input.disabled = true;
            try { window.WebSocketManager.send({ type: 'setServerLlmConfig', enabled: input.checked }); }
            catch { this.disconnect(); }
        };
        const status = document.getElementById('serverLlmConfigStatus');
        if (status) status.textContent = value.error || (value.supported ? (value.enabled ? '已启用，随LLM网关按需加载' : '已关闭本机LLM') : '此服务端不支持本机GPU LLM');
        if (value.error) window.showToast?.(value.error, 'error');
    },
    disconnect() {
        const input = document.getElementById('serverLlmEnabledCheck');
        if (input) { input.checked = this.config?.enabled === true; input.disabled = true; }
    }
};
