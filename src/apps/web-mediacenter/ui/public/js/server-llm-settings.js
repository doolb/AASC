'use strict';

// 对应docs/spec/server-llm-media-search.md；初始关闭，等待服务端权威配置。
const KERNEL_LABELS = Object.freeze({
    auto: '自动',
    v2: 'v2 Intel/兼容',
    v3: 'v3 NVIDIA专用'
});

window.ServerLlmSettings = {
    config: null,
    benchmark: null,
    apply(value) {
        this.config = value;
        if (value.benchmark) this.benchmark = value.benchmark;
        const input = document.getElementById('serverLlmEnabledCheck');
        const status = document.getElementById('serverLlmConfigStatus');
        const kernelSelect = document.getElementById('serverLlmKernelSelect');
        const profileCheck = document.getElementById('serverLlmProfileCheck');
        const supported = value.supported === true;
        const benchRunning = ['running', 'cancelling'].includes(this.benchmark?.state);

        if (input) {
            input.checked = value.enabled === true;
            input.disabled = !supported || benchRunning;
            input.onchange = () => this.sendConfig({ enabled: input.checked }, [input]);
        }
        if (kernelSelect && kernelSelect !== status) {
            const pref = KERNEL_LABELS[value.kernelPreference] ? value.kernelPreference : 'auto';
            kernelSelect.value = pref;
            kernelSelect.disabled = !supported || benchRunning;
            kernelSelect.onchange = () => this.sendConfig({ kernelPreference: kernelSelect.value }, [kernelSelect]);
        }
        if (profileCheck && profileCheck !== status) {
            profileCheck.checked = value.profileEnabled === true;
            profileCheck.disabled = !supported || benchRunning;
            profileCheck.onchange = () => this.sendConfig({ profileEnabled: profileCheck.checked }, [profileCheck]);
        }

        if (status) status.textContent = value.error || this.describe(value);
        const detail = document.getElementById('serverLlmRuntimeDetail');
        if (detail && detail !== status) detail.textContent = this.describeDetail(value);
        this.renderBenchmark(status);
        if (value.error) window.showToast?.(value.error, 'error');
    },
    applyBenchmark(bench) {
        if (!bench || typeof bench !== 'object') return;
        this.benchmark = bench;
        if (this.config) this.apply({ ...this.config, benchmark: bench });
        else this.renderBenchmark();
    },
    sendConfig(patch, controls = []) {
        const socket = window.WebSocketManager?.ws;
        if (!socket || socket.readyState !== 1) { this.disconnect(); return; }
        for (const el of controls) if (el) el.disabled = true;
        try {
            window.WebSocketManager.send({ type: 'setServerLlmConfig', ...patch });
        } catch {
            this.disconnect();
        }
    },
    renderBenchmark(statusEl) {
        const runBtn = document.getElementById('serverLlmBenchRunBtn');
        const cancelBtn = document.getElementById('serverLlmBenchCancelBtn');
        const copyBtn = document.getElementById('serverLlmBenchCopyBtn');
        const progress = document.getElementById('serverLlmBenchProgress');
        const report = document.getElementById('serverLlmBenchReport');
        const bench = this.benchmark || {};
        const isRunning = ['running', 'cancelling'].includes(bench.state);
        const canRun = this.config?.supported === true && this.config?.enabled === true
            && !['checking', 'downloading', 'retrying', 'download_failed'].includes(this.config?.state)
            && !isRunning;

        if (runBtn && runBtn !== statusEl) {
            runBtn.disabled = !canRun;
            runBtn.onclick = () => {
                const socket = window.WebSocketManager?.ws;
                if (!socket || socket.readyState !== 1) { this.disconnect(); return; }
                runBtn.disabled = true;
                try { window.WebSocketManager.send({ type: 'startServerLlmBenchmark', mode: 'compare' }); }
                catch { this.disconnect(); }
            };
        }
        if (cancelBtn && cancelBtn !== statusEl) {
            if (cancelBtn.style) cancelBtn.style.display = isRunning ? '' : 'none';
            cancelBtn.disabled = bench.state === 'cancelling';
            cancelBtn.onclick = () => {
                const socket = window.WebSocketManager?.ws;
                if (!socket || socket.readyState !== 1) { this.disconnect(); return; }
                try { window.WebSocketManager.send({ type: 'cancelServerLlmBenchmark' }); }
                catch { this.disconnect(); }
            };
        }
        if (progress && progress !== statusEl) {
            const pct = bench.totalSteps > 0 ? ` (${bench.completedSteps || 0}/${bench.totalSteps})` : '';
            progress.textContent = bench.progress ? `${bench.progress}${isRunning ? pct : ''}` : '';
        }
        const reportText = typeof bench.reportText === 'string' ? bench.reportText : '';
        if (report && report !== statusEl) {
            report.value = reportText;
            if (report.style) report.style.display = reportText ? '' : 'none';
        }
        if (copyBtn && copyBtn !== statusEl) {
            copyBtn.disabled = !reportText;
            copyBtn.onclick = () => this.copyReport(reportText);
        }
    },
    async copyReport(text) {
        if (!text) return;
        try {
            if (navigator?.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                window.showToast?.('性能测试报告已复制', 'success');
                return;
            }
        } catch {}
        const area = document.getElementById('serverLlmBenchReport');
        if (area) {
            area.style.display = '';
            area.focus();
            area.select();
            try {
                document.execCommand?.('copy');
                window.showToast?.('性能测试报告已复制', 'success');
                return;
            } catch {}
        }
        window.showToast?.('无法自动复制，请手动全选文本框内容复制', 'warning');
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
    describeDetail(value) {
        if (!value.supported || !value.enabled) return '';
        const parts = [];
        const prefLabel = KERNEL_LABELS[value.kernelPreference] || value.kernelPreference || '自动';
        parts.push(`用户选择：${prefLabel}`);
        if (value.state === 'ready') {
            if (value.kernel) parts.push(`实际加载：${value.kernel}`);
            if (value.subgroupSize) parts.push(`Subgroup=${value.subgroupSize}`);
            if (value.driverVersion) parts.push(`驱动 ${value.driverVersion}`);
            if (value.vulkanVersion) parts.push(`Vulkan ${value.vulkanVersion}`);
            if (value.fallbackReason) parts.push(`回退原因：${value.fallbackReason}`);
        }
        parts.push(`详细性能分析：${value.profileEnabled ? '开启' : '关闭'}`);
        return parts.join(' · ');
    },
    disconnect() {
        const input = document.getElementById('serverLlmEnabledCheck');
        const status = document.getElementById('serverLlmConfigStatus');
        if (input) { input.checked = this.config?.enabled === true; input.disabled = true; }
        const kernelSelect = document.getElementById('serverLlmKernelSelect');
        if (kernelSelect && kernelSelect !== status) { kernelSelect.value = this.config?.kernelPreference || 'auto'; kernelSelect.disabled = true; }
        const profileCheck = document.getElementById('serverLlmProfileCheck');
        if (profileCheck && profileCheck !== status) { profileCheck.checked = this.config?.profileEnabled === true; profileCheck.disabled = true; }
        const runBtn = document.getElementById('serverLlmBenchRunBtn');
        if (runBtn && runBtn !== status) runBtn.disabled = true;
        if (status) status.textContent = '连接已断开，等待服务器配置';
    }
};
