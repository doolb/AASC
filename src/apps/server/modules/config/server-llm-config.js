'use strict';

const ALLOWED_KERNELS = new Set(['auto', 'v2', 'v3']);

function supportsDesktopLlm({ platform, arch }, android) {
    return !android && arch === 'x64' && ['linux', 'win32'].includes(platform);
}

function normalizeKernelPreference(value) {
    return typeof value === 'string' && ALLOWED_KERNELS.has(value) ? value : 'auto';
}

// 对应docs/spec/server-llm-media-search.md：保存成功后发布权威值。
function createServerLlmConfig({ config, isControl, broadcast, changed, getStatus, benchmark, supported = true }) {
    const snapshot = (extra = {}) => {
        const enabled = supported && config.get('llm.desktopGpuEnabled', false) === true;
        const kernelPreference = normalizeKernelPreference(config.get('llm.desktopGpuKernel', 'auto'));
        const profileEnabled = config.get('llm.desktopGpuProfileEnabled', false) === true;
        // 网关释放时路由器保留最后一次设备信息，断开后不再显示为就绪。
        const current = enabled ? getStatus?.() : null;
        const status = current?.connected === false ? null : current;
        const isReady = status?.state === 'ready';
        return {
            type: 'serverLlmConfig',
            supported,
            enabled,
            kernelPreference,
            profileEnabled,
            state: enabled ? status?.state || 'not_ready' : 'disabled',
            device: status?.device,
            backend: status?.backend,
            localMemoryMiB: status?.localMemoryMiB,
            requestedKernel: isReady ? (status?.requestedKernel || kernelPreference) : kernelPreference,
            kernel: isReady ? status.kernel : undefined,
            fallbackReason: isReady && status.fallbackReason ? status.fallbackReason : undefined,
            driverVersion: isReady ? status.driverVersion : undefined,
            vulkanVersion: isReady ? status.vulkanVersion : undefined,
            subgroupSize: isReady ? status.subgroupSize : undefined,
            memorySummary: isReady ? status.memorySummary : undefined,
            allocatedDeviceMiB: isReady ? status.allocatedDeviceMiB : undefined,
            modelLoadMs: isReady ? status.modelLoadMs : undefined,
            timestampSupported: isReady ? status.timestampSupported : undefined,
            filename: status?.filename,
            attempt: status?.attempt,
            completedBytes: status?.completedBytes,
            totalBytes: status?.totalBytes,
            loadError: status?.error || undefined,
            benchmark: benchmark?.snapshot?.() || undefined,
            ...extra
        };
    };

    const handlers = {
        getServerLlmConfig: async (_data, ws) => {
            ws.send(JSON.stringify(snapshot()));
        },
        setServerLlmConfig: async (data, ws) => {
            try {
                const prevEnabled = supported && config.get('llm.desktopGpuEnabled', false) === true;
                const prevKernel = normalizeKernelPreference(config.get('llm.desktopGpuKernel', 'auto'));
                const prevProfile = config.get('llm.desktopGpuProfileEnabled', false) === true;

                const hasEnabled = Object.prototype.hasOwnProperty.call(data, 'enabled');
                const hasKernel = Object.prototype.hasOwnProperty.call(data, 'kernelPreference')
                    || Object.prototype.hasOwnProperty.call(data, 'kernel');
                const hasProfile = Object.prototype.hasOwnProperty.call(data, 'profileEnabled');

                const nextEnabled = hasEnabled ? data.enabled : prevEnabled;
                if (typeof nextEnabled !== 'boolean') throw new Error('LLM开关必须为布尔值');
                if (nextEnabled && !supported) throw new Error('此服务端不支持本机GPU LLM');

                const rawKernel = Object.prototype.hasOwnProperty.call(data, 'kernelPreference')
                    ? data.kernelPreference : data.kernel;
                const nextKernel = hasKernel ? rawKernel : prevKernel;
                if (typeof nextKernel !== 'string' || !ALLOWED_KERNELS.has(nextKernel)) {
                    throw new Error('推理内核仅支持 auto、v2 或 v3');
                }

                const nextProfile = hasProfile ? data.profileEnabled : prevProfile;
                if (typeof nextProfile !== 'boolean') throw new Error('详细性能分析开关必须为布尔值');

                if (hasEnabled && config.set('llm.desktopGpuEnabled', nextEnabled) === false) {
                    throw new Error('LLM配置保存失败');
                }
                if (hasKernel && config.set('llm.desktopGpuKernel', nextKernel) === false) {
                    throw new Error('LLM内核配置保存失败');
                }
                if (hasProfile && config.set('llm.desktopGpuProfileEnabled', nextProfile) === false) {
                    throw new Error('LLM性能分析配置保存失败');
                }

                const reloadNeeded = nextEnabled && prevEnabled && (nextKernel !== prevKernel || nextProfile !== prevProfile);
                await changed?.(nextEnabled, {
                    enabled: nextEnabled,
                    kernelPreference: nextKernel,
                    profileEnabled: nextProfile,
                    reloadNeeded
                });
                broadcast?.(snapshot({ requestId: data.requestId }));
            } catch (error) {
                ws.send(JSON.stringify(snapshot({ requestId: data.requestId, error: error.message })));
            }
        },
        startServerLlmBenchmark: async (data, ws) => {
            try {
                if (!benchmark) throw new Error('当前服务端未启用一键性能测试模块');
                const mode = data.mode === 'current' ? 'current' : 'compare';
                const kernels = Array.isArray(data.kernels) ? data.kernels : undefined;
                void benchmark.start({ mode, kernels }).catch(error => {
                    ws.send(JSON.stringify(snapshot({ requestId: data.requestId, error: error.message })));
                });
                broadcast?.(snapshot({ requestId: data.requestId }));
            } catch (error) {
                ws.send(JSON.stringify(snapshot({ requestId: data.requestId, error: error.message })));
            }
        },
        cancelServerLlmBenchmark: async (data, ws) => {
            try {
                if (!benchmark) throw new Error('当前服务端未启用一键性能测试模块');
                benchmark.cancel();
                broadcast?.(snapshot({ requestId: data.requestId }));
            } catch (error) {
                ws.send(JSON.stringify(snapshot({ requestId: data.requestId, error: error.message })));
            }
        }
    };

    return {
        snapshot,
        async handle(data, ws) {
            const fn = handlers[data?.type];
            if (!fn) return false;
            if (!isControl(ws)) return true;
            await fn(data, ws);
            return true;
        }
    };
}

module.exports = { createServerLlmConfig, supportsDesktopLlm, normalizeKernelPreference, ALLOWED_KERNELS };
