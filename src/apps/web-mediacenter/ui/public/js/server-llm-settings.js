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
        if (status) status.textContent = value.error || this.describe(value);
        if (value.error) window.showToast?.(value.error, 'error');
    },
    describe(value) {
        if (!value.supported) return '本机 GPU LLM 需要 Windows x64 或 Linux x64 桌面服务端';
        if (!value.enabled) return '已关闭本机LLM';
        if (value.loadError) return `加载失败 · ${value.loadError}`;
        if (value.state !== 'ready') return '已启用，随LLM网关按需加载';
        const memory = value.localMemoryMiB ? `设备本地内存 ${value.localMemoryMiB} MiB` : '';
        return ['已就绪', value.device, memory, value.backend].filter(Boolean).join(' · ');
    },
    disconnect() {
        const input = document.getElementById('serverLlmEnabledCheck');
        if (input) { input.checked = this.config?.enabled === true; input.disabled = true; }
    }
};
