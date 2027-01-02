'use strict';

function createRouterError(message, code, statusCode = 503, details = {}) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = statusCode;
    Object.assign(error, details);
    return error;
}

function normalizeDisplayId(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeThreadCount(value) {
    return Number.isInteger(value) && value >= 0 ? value : null;
}

function normalizeStatus(displayId, status = {}) {
    const capabilities = status.capabilities || {};
    const capability = capabilities.llm || {};
    const hasCapabilityEnabled = capability && typeof capability.enabled === 'boolean';
    const enabled = hasCapabilityEnabled
        ? capability.enabled
        : status.enabled !== false;
    const detectedSupported = status.supported === true
        || status.llmSupported === true
        || capability.supported === true;
    const supported = enabled && detectedSupported;
    const selectedModelId = normalizeDisplayId(status.selectedModelId);
    // 新版 APK 同时上报实际已加载模型；旧 APK 没有该字段时沿用 selectedModelId 兼容。
    const loadedModelId = normalizeDisplayId(status.loadedModelId) || selectedModelId;
    const selectedRevision = normalizeDisplayId(status.selectedRevision);
    const loadedRevision = normalizeDisplayId(status.loadedRevision) || selectedRevision;
    const modelReady = loadedModelId === selectedModelId;
    const ready = supported && status.ready === true && modelReady;
    const state = typeof status.state === 'string' && status.state.trim()
        ? status.state.trim()
        : (status.ready === true ? 'ready' : 'not_ready');
    return {
        displayId,
        state,
        connected: status.connected !== false,
        enabled,
        supported,
        ready,
        selectedModelId,
        selectedRevision,
        loadedModelId,
        loadedRevision,
        threadCount: normalizeThreadCount(status.threadCount),
        loadedThreadCount: normalizeThreadCount(status.loadedThreadCount),
        activeRequests: Number.isInteger(status.activeRequests) && status.activeRequests >= 0
            ? status.activeRequests
            : 0,
        queueDepth: Number.isInteger(status.queueDepth) && status.queueDepth >= 0
            ? status.queueDepth
            : 0,
        error: typeof status.error === 'string' ? status.error : null,
        ...(Number.isSafeInteger(status.localMemoryMiB) && status.localMemoryMiB > 0 ? { localMemoryMiB: status.localMemoryMiB } : {}),
        // 仅保留就绪设备的短标识与运行诊断字段，释放、掉线和切换模型时去掉旧值。
        ...(state === 'ready' && status.connected !== false && ready ? {
            ...(typeof status.kernel === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(status.kernel) ? { kernel: status.kernel } : {}),
            ...(typeof status.requestedKernel === 'string' && /^[a-zA-Z0-9._-]{1,32}$/.test(status.requestedKernel) ? { requestedKernel: status.requestedKernel } : {}),
            ...(typeof status.fallbackReason === 'string' && status.fallbackReason.trim() ? { fallbackReason: status.fallbackReason.trim().slice(0, 256) } : {}),
            ...(typeof status.driverVersion === 'string' && status.driverVersion.trim() ? { driverVersion: status.driverVersion.trim().slice(0, 64) } : {}),
            ...(typeof status.vulkanVersion === 'string' && status.vulkanVersion.trim() ? { vulkanVersion: status.vulkanVersion.trim().slice(0, 32) } : {}),
            ...(Number.isSafeInteger(status.subgroupSize) && status.subgroupSize > 0 ? { subgroupSize: status.subgroupSize } : {}),
            ...(typeof status.memorySummary === 'string' && status.memorySummary.trim() ? { memorySummary: status.memorySummary.trim().slice(0, 256) } : {}),
            ...(Number.isFinite(status.allocatedDeviceMiB) && status.allocatedDeviceMiB >= 0 ? { allocatedDeviceMiB: status.allocatedDeviceMiB } : {}),
            ...(Number.isFinite(status.modelLoadMs) && status.modelLoadMs >= 0 ? { modelLoadMs: status.modelLoadMs } : {}),
            ...(typeof status.timestampSupported === 'boolean' ? { timestampSupported: status.timestampSupported } : {}),
            ...(typeof status.profileEnabled === 'boolean' ? { profileEnabled: status.profileEnabled } : {})
        } : {}),
        ...Object.fromEntries(['engine', 'backend', 'device'].filter(key => typeof status[key] === 'string').map(key => [key, status[key]]))
    };
}

class LlmRouter {
    constructor({ maxQueueLength = 16, logger = () => {}, preferredDisplayId = null } = {}) {
        this.maxQueueLength = Number.isInteger(maxQueueLength) && maxQueueLength > 0
            ? maxQueueLength
            : 16;
        this.logger = logger;
        this.preferredDisplayId = preferredDisplayId;
        this.displays = new Map();
        this.requests = new Map();
    }

    registerDisplay(displayId, status = {}) {
        const normalizedId = normalizeDisplayId(displayId);
        if (!normalizedId) return null;
        const current = this.displays.get(normalizedId);
        const next = normalizeStatus(normalizedId, {
            ...(current || {}),
            ...status,
            connected: true
        });
        this.displays.set(normalizedId, next);
        return { ...next };
    }

    updateDisplayStatus(displayId, status = {}) {
        return this.registerDisplay(displayId, status);
    }

    unregisterDisplay(displayId) {
        const normalizedId = normalizeDisplayId(displayId);
        if (!normalizedId) return [];
        const current = this.displays.get(normalizedId);
        if (current) {
            this.displays.set(normalizedId, normalizeStatus(normalizedId, {
                ...current,
                connected: false,
                ready: false
            }));
        }
        return [...this.requests.values()]
            .filter((request) => request.displayId === normalizedId)
            .map((request) => request.requestId);
    }

    getDisplayStatus(displayId) {
        const status = this.displays.get(displayId);
        return status ? { ...status } : null;
    }

    listDisplayStatuses() {
        return [...this.displays.values()].map((status) => ({ ...status }));
    }

    getCandidates(modelId) {
        return [...this.displays.values()]
            .filter((display) => display.connected
                && display.supported
                && display.ready
                && display.loadedModelId === modelId)
            .sort((left, right) => {
                const priority = Number(right.displayId === this.preferredDisplayId) - Number(left.displayId === this.preferredDisplayId);
                if (priority) return priority;
                const leftLoad = left.activeRequests + left.queueDepth;
                const rightLoad = right.activeRequests + right.queueDepth;
                return leftLoad - rightLoad || left.displayId.localeCompare(right.displayId);
            });
    }

    resolveTarget({ modelId, displayId = null }) {
        const normalizedModelId = normalizeDisplayId(modelId);
        if (!normalizedModelId) {
            throw createRouterError('缺少模型名', 'LLM_MODEL_REQUIRED', 400);
        }
        const normalizedDisplayId = normalizeDisplayId(displayId);
        if (normalizedDisplayId) {
            const target = this.displays.get(normalizedDisplayId);
            if (!target || !target.connected || !target.supported || !target.ready) {
                throw createRouterError('指定显示端不可用', 'LLM_TARGET_UNAVAILABLE', 503, {
                    displayId: normalizedDisplayId
                });
            }
            if (target.loadedModelId !== normalizedModelId) {
                throw createRouterError('指定显示端未加载请求模型', 'LLM_MODEL_MISMATCH', 409, {
                    displayId: normalizedDisplayId
                });
            }
            if (target.activeRequests + target.queueDepth >= this.maxQueueLength) {
                throw createRouterError('指定显示端 LLM 队列已满', 'LLM_QUEUE_FULL', 429, {
                    displayId: normalizedDisplayId
                });
            }
            return { ...target };
        }

        const candidates = this.getCandidates(normalizedModelId);
        const target = candidates.find((candidate) => (
            candidate.activeRequests + candidate.queueDepth < this.maxQueueLength
        ));
        if (target) return { ...target };
        if (candidates.length > 0) {
            throw createRouterError('LLM 队列已满', 'LLM_QUEUE_FULL', 429);
        }
        throw createRouterError('没有可用的本地 LLM 显示端', 'LLM_TARGET_UNAVAILABLE', 503);
    }

    acquire(requestId, { modelId, displayId = null }) {
        const target = this.resolveTarget({ modelId, displayId });
        const current = this.displays.get(target.displayId);
        current.queueDepth += 1;
        const request = {
            requestId,
            modelId,
            displayId: target.displayId,
            active: false
        };
        this.requests.set(requestId, request);
        this.logger('queued', { ...request, targetLoad: current.activeRequests + current.queueDepth });
        return { ...request, target: { ...current } };
    }

    markActive(requestId) {
        const request = this.requests.get(requestId);
        if (!request || request.active) return false;
        const display = this.displays.get(request.displayId);
        if (!display) return false;
        display.queueDepth = Math.max(0, display.queueDepth - 1);
        display.activeRequests += 1;
        request.active = true;
        return true;
    }

    release(requestId) {
        const request = this.requests.get(requestId);
        if (!request) return false;
        const display = this.displays.get(request.displayId);
        if (display) {
            if (request.active) {
                display.activeRequests = Math.max(0, display.activeRequests - 1);
            } else {
                display.queueDepth = Math.max(0, display.queueDepth - 1);
            }
        }
        this.requests.delete(requestId);
        this.logger('released', { ...request });
        return true;
    }

    getRequest(requestId) {
        const request = this.requests.get(requestId);
        return request ? { ...request } : null;
    }
}

module.exports = {
    LlmRouter,
    createRouterError,
    normalizeStatus
};
