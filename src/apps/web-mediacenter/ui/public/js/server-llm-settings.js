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
        if (value.state === 'download_failed') return `模型下载失败 · ${value.loadError}。关闭再开启可重试`;
        if (value.state === 'loading') return '正在加载本机 GPU 模型';
        if (value.state === 'prepared') return '模型已校验，等待 LLM 网关启动';
        if (['checking', 'downloading', 'retrying'].includes(value.state)) {
            const action = { checking: '校验模型', downloading: '下载模型', retrying: '等待重试' }[value.state];
            const percent = value.totalBytes ? Math.floor(100 * value.completedBytes / value.totalBytes) : 0;
            const retry = value.attempt > 1 ? `第 ${value.attempt}/3 次` : '';
            return [action, `${percent}%`, value.filename, retry].filter(Boolean).join(' · ');
        }
        if (value.loadError) return `加载失败 · ${value.loadError}`;
        if (value.state !== 'ready') return '已启用，随LLM网关按需加载';
        const memory = value.localMemoryMiB ? `设备本地内存 ${value.localMemoryMiB} MiB` : '';
        const kernel = value.kernel ? '内核 ' + value.kernel : '内核未上报';
        return ['已就绪', value.device, memory, value.backend, kernel].filter(Boolean).join(' · ');
    },
    disconnect() {
        const input = document.getElementById('serverLlmEnabledCheck');
        if (input) { input.checked = this.config?.enabled === true; input.disabled = true; }
        const status = document.getElementById('serverLlmConfigStatus');
        if (status) status.textContent = '连接已断开，等待服务器配置';
    }
};
