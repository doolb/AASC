const path = require('path');
const fs = require('fs');
const os = require('os');
const DataSnapshot = require('../../../../core/data-snapshot');
const { USER_CONFIG_DIR } = require('./user-config-paths');
const {
    resolveReleaseRuntimeContext,
    validateReleaseRuntimeContext
} = require('../../../../core/release-runtime-context');
const { normalizeControlTheme } = require('./control-theme-config');
const { DEFAULT_MAX_MIB, normalizeAudioCacheMaxMiB } = require('../../../../external/tts/tts-audio-cache-config');
const { normalizeSettings: normalizeTtsProviderSettings, redactSettings: redactTtsProviderSettings,
    SELECTION_BUSINESSES } = require('../tts/tts-provider-settings');
const { normalizeVoiceConfig, validateBusinessProvider } = require('../tts/tts-provider-policy');

const PROJECT_ROOT = path.resolve(process.env.AASC_PROJECT_ROOT || path.resolve(__dirname, '../../../../../'));
const RUNTIME_CONTEXT = resolveReleaseRuntimeContext({
    projectRoot: PROJECT_ROOT,
    homeDir: os.homedir(),
    argv: process.argv,
    environment: process.env
});
validateReleaseRuntimeContext(RUNTIME_CONTEXT);
const CONFIG_FILE = RUNTIME_CONTEXT.configFile;
const USER_CONFIG_FILE = path.join(USER_CONFIG_DIR, 'userconfig.json');

const defaultDisplayState = {
    currentMedia: null,
    showStatusBar: true,
    mmdVisible: true,
    currentMediaProgress: null,
    rotation: 0,
    fit: 'contain',
    crop: { x: 0, y: 0, width: 100, height: 100 },
    volume: 100,
    playlist: [],
    sleep: { enabled: true, startHour: 23, endHour: 8, deepStartHour: 1, deepEndHour: 6 }
};

const CPU_AFFINITY_ENGINES = ['asr', 'tts', 'llm'];
const CPU_AFFINITY_FIELDS = ['bigCoreCount', 'littleCoreCount'];
const CPU_AFFINITY_BOOLEAN_FIELDS = ['preferBigCores'];
const DEFAULT_DISPLAY_BACKGROUND_GLOW = Object.freeze({ color: '#8FA8D5', centerRange: 10, spread: 58 });
const DEFAULT_TTS_BACKGROUND_OPACITY = 0.2;
const DEFAULT_SERVER_PORT = 8081;
const DEFAULT_CPU_AFFINITY = {
    asr: { bigCoreCount: 1, littleCoreCount: 1, preferBigCores: false },
    tts: { bigCoreCount: 1, littleCoreCount: 1, preferBigCores: false },
    llm: { bigCoreCount: 2, littleCoreCount: 0, preferBigCores: true }
};
const LLM_DEFAULT_MODEL_MAPPING_MAX_COUNT = 64;
const LLM_DEFAULT_MODEL_MAPPING_MAX_NAME_LENGTH = 256;
// 离线包和本地 MNNChat 默认使用的入口名称。该映射只改变请求入口名，实际模型仍由 manifest 和 ready 状态校验。
const DEFAULT_LLM_MODEL_MAPPINGS = [{
    externalModelName: 'qwen3.5-0.8b',
    modelId: 'qwen3.5-0.8b-claude-opus-distilled-mnn'
}];

function isNonNegativeInteger(value) {
    return Number.isInteger(value) && value >= 0;
}

function normalizeDisplayBackgroundGlowConfig(rawConfig, fallbackConfig = DEFAULT_DISPLAY_BACKGROUND_GLOW) {
    const source = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
        ? rawConfig
        : {};
    const fallback = fallbackConfig && typeof fallbackConfig === 'object' && !Array.isArray(fallbackConfig)
        ? fallbackConfig
        : DEFAULT_DISPLAY_BACKGROUND_GLOW;
    const normalizeValue = (value, fallbackValue, minimum, maximum, defaultValue) => {
        const base = Number.isFinite(fallbackValue)
            ? Math.min(maximum, Math.max(minimum, Math.round(fallbackValue)))
            : defaultValue;
        const number = Number.isFinite(value) ? value : base;
        return Math.min(maximum, Math.max(minimum, Math.round(number)));
    };

    const isHexColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
    const fallbackColor = isHexColor(fallback.color)
        ? fallback.color.toUpperCase()
        : DEFAULT_DISPLAY_BACKGROUND_GLOW.color;

    return {
        color: isHexColor(source.color) ? source.color.toUpperCase() : fallbackColor,
        centerRange: normalizeValue(
            source.centerRange,
            fallback.centerRange,
            0,
            20,
            DEFAULT_DISPLAY_BACKGROUND_GLOW.centerRange
        ),
        spread: normalizeValue(source.spread, fallback.spread, 25, 90, DEFAULT_DISPLAY_BACKGROUND_GLOW.spread)
    };
}

function validateDisplayBackgroundGlowPayload(payload, fallbackConfig = DEFAULT_DISPLAY_BACKGROUND_GLOW) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, message: '背景光晕配置必须是对象' };
    }
    if (payload.color !== undefined && (typeof payload.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(payload.color))) {
        return { ok: false, message: 'color 必须是 #RRGGBB 颜色值' };
    }
    for (const key of ['centerRange', 'spread']) {
        if (payload[key] !== undefined && !Number.isFinite(payload[key])) {
            return { ok: false, message: `${key} 必须是有限数值` };
        }
    }

    return {
        ok: true,
        config: normalizeDisplayBackgroundGlowConfig(payload, fallbackConfig)
    };
}

// TTS 仅调字幕背景峰值，不把整体 opacity 施加到文字；远端值使用 0..1 比例并按 1% 步长规范化。
function normalizeTtsBackgroundOpacity(value, fallback = DEFAULT_TTS_BACKGROUND_OPACITY) {
    const normalizeValue = candidate => {
        if (!Number.isFinite(candidate)) return null;
        return Math.min(1, Math.max(0, Math.round(candidate * 100) / 100));
    };
    return normalizeValue(value) ?? normalizeValue(fallback) ?? DEFAULT_TTS_BACKGROUND_OPACITY;
}

function validateTtsBackgroundOpacity(value) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
        return { ok: false, message: 'TTS 背景透明度必须是 0–1 之间的数值' };
    }
    return { ok: true, opacity: normalizeTtsBackgroundOpacity(value) };
}

// 端口必须是合法整数；读取持久化配置时可安全回退，接收远端写入时则由 validateServerPort 严格拒绝。
function normalizeServerPort(value, fallback = DEFAULT_SERVER_PORT) {
    const isValidPort = candidate => Number.isInteger(candidate) && candidate >= 1 && candidate <= 65535;
    if (isValidPort(value)) return value;
    return isValidPort(fallback) ? fallback : DEFAULT_SERVER_PORT;
}

function validateServerPort(value) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
        return { ok: false, message: '服务器端口必须是 1–65535 之间的整数' };
    }
    return { ok: true, port: value };
}

function cloneCpuAffinityConfig(cpuAffinity = DEFAULT_CPU_AFFINITY) {
    const source = cpuAffinity && typeof cpuAffinity === 'object'
        ? cpuAffinity
        : {};
    return CPU_AFFINITY_ENGINES.reduce((result, engine) => {
        result[engine] = {
            ...DEFAULT_CPU_AFFINITY[engine],
            ...(source[engine] || {})
        };
        return result;
    }, {});
}

function getCpuAffinityEngineSlotCount(engineConfig) {
    return (engineConfig?.bigCoreCount || 0) + (engineConfig?.littleCoreCount || 0);
}

function normalizeCpuAffinityEngine(engine, rawConfig, fallbackConfig) {
    const normalizedEngine = { ...fallbackConfig[engine] };

    CPU_AFFINITY_FIELDS.forEach((field) => {
        const value = rawConfig?.[engine]?.[field];
        if (isNonNegativeInteger(value)) {
            normalizedEngine[field] = value;
        }
    });
    CPU_AFFINITY_BOOLEAN_FIELDS.forEach((field) => {
        if (typeof rawConfig?.[engine]?.[field] === 'boolean') {
            normalizedEngine[field] = rawConfig[engine][field];
        }
    });

    // 持久化配置或缺省输入如果把单个引擎变成 0/0，则回退该引擎默认值，避免向下游发出不可运行配置。
    if (getCpuAffinityEngineSlotCount(normalizedEngine) <= 0) {
        return { ...fallbackConfig[engine] };
    }

    return normalizedEngine;
}

// 对存量配置做宽容读取：缺失或旧值损坏时回退默认值，避免旧配置把新协议读坏。
function normalizeCpuAffinityConfig(rawConfig, fallbackConfig = DEFAULT_CPU_AFFINITY) {
    const normalizedFallback = cloneCpuAffinityConfig(fallbackConfig);
    const normalized = {};

    CPU_AFFINITY_ENGINES.forEach((engine) => {
        normalized[engine] = normalizeCpuAffinityEngine(engine, rawConfig, normalizedFallback);
    });

    return normalized;
}

function validateCpuAffinityPayload(payload, fallbackConfig = DEFAULT_CPU_AFFINITY) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, message: 'cpuAffinity 配置必须是对象' };
    }

    const normalized = cloneCpuAffinityConfig(fallbackConfig);

    for (const engine of CPU_AFFINITY_ENGINES) {
        const engineConfig = payload[engine];
        if (engineConfig === undefined) {
            continue;
        }
        if (!engineConfig || typeof engineConfig !== 'object' || Array.isArray(engineConfig)) {
            return { ok: false, message: `${engine} 配置必须是对象` };
        }

        for (const field of CPU_AFFINITY_FIELDS) {
            const value = engineConfig[field];
            if (value === undefined) {
                continue;
            }
            if (!isNonNegativeInteger(value)) {
                return { ok: false, message: `${engine}.${field} 必须是非负整数` };
            }
            normalized[engine][field] = value;
        }

        for (const field of CPU_AFFINITY_BOOLEAN_FIELDS) {
            const value = engineConfig[field];
            if (value === undefined) {
                continue;
            }
            if (typeof value !== 'boolean') {
                return { ok: false, message: `${engine}.${field} 必须是布尔值` };
            }
            normalized[engine][field] = value;
        }

        if (getCpuAffinityEngineSlotCount(normalized[engine]) <= 0) {
            return { ok: false, message: `${engine} 至少保留一个 CPU 槽位` };
        }
    }

    return { ok: true, value: normalized };
}

function normalizeLlmDefaultModelMappings(rawMappings, availableModelIds = [], reservedNames = []) {
    if (!Array.isArray(rawMappings)) {
        return { ok: false, message: 'defaultModelMappings 必须是数组' };
    }
    if (rawMappings.length > LLM_DEFAULT_MODEL_MAPPING_MAX_COUNT) {
        return { ok: false, message: `默认模型映射最多支持 ${LLM_DEFAULT_MODEL_MAPPING_MAX_COUNT} 条` };
    }

    const modelIds = new Set((Array.isArray(availableModelIds) ? availableModelIds : [])
        .filter((value) => typeof value === 'string')
        .map((value) => value.trim()));
    const reserved = new Set((Array.isArray(reservedNames) ? reservedNames : [])
        .filter((value) => typeof value === 'string')
        .map((value) => value.trim()));
    const externalNames = new Set();
    const normalized = [];

    for (const rawMapping of rawMappings) {
        if (!rawMapping || typeof rawMapping !== 'object' || Array.isArray(rawMapping)) {
            return { ok: false, message: '默认映射项必须是对象' };
        }
        const externalModelName = typeof rawMapping.externalModelName === 'string'
            ? rawMapping.externalModelName.trim()
            : '';
        const modelId = typeof rawMapping.modelId === 'string'
            ? rawMapping.modelId.trim()
            : '';

        if (!externalModelName && !modelId) continue;
        if (!externalModelName) return { ok: false, message: '外部模型名不能为空' };
        if (!modelId) return { ok: false, message: '内部模型不能为空' };
        if (externalModelName.length > LLM_DEFAULT_MODEL_MAPPING_MAX_NAME_LENGTH) {
            return { ok: false, message: `外部模型名不能超过 ${LLM_DEFAULT_MODEL_MAPPING_MAX_NAME_LENGTH} 个字符` };
        }
        if (modelId.length > LLM_DEFAULT_MODEL_MAPPING_MAX_NAME_LENGTH) {
            return { ok: false, message: `内部模型 ID 不能超过 ${LLM_DEFAULT_MODEL_MAPPING_MAX_NAME_LENGTH} 个字符` };
        }
        if (externalNames.has(externalModelName)) {
            return { ok: false, message: `外部模型名重复: ${externalModelName}` };
        }
        if (reserved.has(externalModelName)) {
            return { ok: false, message: `外部模型名与已存在模型别名冲突: ${externalModelName}` };
        }
        if (!modelIds.has(modelId)) {
            return { ok: false, message: `内部模型不存在: ${modelId}` };
        }

        externalNames.add(externalModelName);
        normalized.push({ externalModelName, modelId });
    }

    return { ok: true, value: normalized };
}

function createCpuAffinityChangedMessage(cpuAffinity) {
    return {
        type: 'cpuAffinityChanged',
        cpuAffinity: normalizeCpuAffinityConfig(cpuAffinity)
    };
}

function createCpuConfigMessage(cpuAffinity) {
    const normalized = normalizeCpuAffinityConfig(cpuAffinity);
    return {
        type: 'cpuConfig',
        asr: normalized.asr,
        tts: normalized.tts,
        llm: normalized.llm
    };
}

function applyCpuAffinityConfigUpdate({
    body,
    setConfig = (key, value) => config.set(key, value),
    broadcastToControls = () => {},
    broadcastCpuConfig = () => {},
    fallbackConfig = DEFAULT_CPU_AFFINITY
}) {
    const result = validateCpuAffinityPayload(body, fallbackConfig);
    if (!result.ok) {
        return {
            statusCode: 400,
            body: { status: 'error', message: result.message }
        };
    }

    setConfig('cpuAffinity', result.value);
    broadcastToControls(createCpuAffinityChangedMessage(result.value));
    broadcastCpuConfig(createCpuConfigMessage(result.value));

    return {
        statusCode: 200,
        body: {
            status: 'success',
            cpuAffinity: result.value
        }
    };
}

class Config extends DataSnapshot {
    static defaults = {
        server: {
            port: 8081
        },
        // AASC 节点角色和主服务器地址。默认保持当前进程为主服务器，
        // 子服务器通过修改 aasc.role 后主动连接 mainServerUrl。
        aasc: {
            role: 'main',
            mainServerUrl: 'https://192.168.1.39:8081',
            nodeId: '',
            nodeName: '',
            advertisedUrl: '',
            heartbeatIntervalMs: 30000,
            reconnectMinMs: 1000,
            reconnectMaxMs: 30000
        },
       tts: {
           serviceUrl: 'http://192.168.1.16:3000/api/tts',
           defaultVoice: 'Microsoft Xiaoxiao',
           defaultSpeed: 0,
           requestTimeoutMs: 20000,
           extraTimeoutPerPending: 10000,
            maxErrorBytes: 65536,
            audioCacheMaxMiB: DEFAULT_MAX_MIB,
            device: 'server',
            serverEnabled: true,
            aiReplyDefault: { provider: 'system', voice: null },
            textMedia: { provider: 'system', voice: null },
            systemBroadcast: { provider: 'system', voice: null }
       },
        asr: {
            backend: 'vulkan-compute-fp32',
            mode: 'gpu',
            maxQueueLength: 8,
            mallocTrimEnabled: true,
            requireChinese: false,
            languageMode: 'zh',
            denoise: false,
            serverEnabled: true,
            isolateProcess: {
                enabled: false,
                requestTimeoutMs: 60000,
                autoRestart: true
            }
        },
        // 本地 LLM 路由参数；模型清单和具体模型文件仍由 res/models/llm 管理。
        llm: {
            desktopGpuEnabled: false,
            desktopGpuKernel: 'auto',
            desktopGpuProfileEnabled: false,
            maxQueueLength: 16,
            requestTimeoutMs: 120000,
            defaultModelMappings: DEFAULT_LLM_MODEL_MAPPINGS
        },
        ui: {
            controlTheme: 'dark'
        },
        display: {
            versionCheckIntervalMs: 30000
        },
        cpuAffinity: cloneCpuAffinityConfig(),
        voiceprint: {
            enabled: true,
            extraction: 'server',
            threshold: 0.3,
            multiSpeaker: true,
            multiMode: 'fast',
            speakerCount: 'AUTO',
            pauseRecordingDuringPlayback: true,
            acceptVoiceInputDuringTtsWithoutVoiceprint: false,
            vadSilenceDurationMs: 500,
            vadMinSpeechDurationMs: 300,
            asrResultDetailLog: true
        },
        voiceCommand: {
            conversationConfirmationMode: 'off',
            addressedGroupMode: 'temporary',
            temporaryConversationWindowMs: 30000,
            conversationWindowMs: 180000,
            temporaryHistoryGroups: 10,
            temporaryContextGroups: 3,
            defaultWeatherCity: '',
            weatherCities: [
                '北京', '上海', '广州', '深圳', '杭州', '南京', '苏州', '成都', '重庆', '天津',
                '武汉', '西安', '长沙', '郑州', '青岛', '厦门', '福州', '宁波', '无锡', '合肥'
            ],
            reminderTemplate: '{content}',
            reminderTemplatePrefix: '',
            reminderTemplateSuffix: '',
            routing: {
                weather: 'system',
                search: 'system'
            }
        },
        repairMode: {
            password: '',
            role: 'mainfront'
        },
        logBrain: {
            errorThreshold: 1,
            warnThreshold: 20,
            memoryWarningThreshold: 85,
            defaultTimeRange: '10m'
        },
        logReportDisplay: { enabled: false, level: 'error' },
        logReportControl: { enabled: false, level: 'error' },
        logBlocklist: [],
        chat: {
            agentBackend: 'codex',
            apiUrl: 'http://192.168.1.12:8080/v1/chat/completions',
            model: 'gpt-3.5-turbo',
            maxTokens: 1000,
            temperature: 0.7,
            apiKey: '',
            contextCount: 0,
            systemPrompt: '你是一个友好的助手，请用简洁的语言回答问题。',
            activeProfile: 'default',
            llmProfiles: [
                {
                    name: 'default',
                    mode: 'llm',
                    protocol: 'openai-responses',
                    apiUrl: 'http://192.168.1.12:8080/v1/chat/completions',
                    model: 'gpt-3.5-turbo',
                    maxTokens: 1000,
                    temperature: 0.7,
                    apiKey: '',
                    contextCount: 0,
                    promptFormat: 'openai'
                }
            ]
        }
    };

    get(key, defaultValue) {
        // 代理及媒体用户数据统一使用用户配置目录，调用方继续使用原有键名。
        if (key === 'network' || key.startsWith('network.') || key === 'media' || key.startsWith('media.')) {
            return userConfig.get(key, defaultValue);
        }
        const keys = key.split('.');
        let value = this._data;
        for (const k of keys) {
            if (value && typeof value === 'object' && k in value) {
                value = value[k];
            } else {
                return defaultValue;
            }
        }
        return value;
    }

    set(key, value) {
        if (key === 'network' || key.startsWith('network.') || key === 'media' || key.startsWith('media.')) {
            const previous = userConfig._deepClone(userConfig._data);
            if (userConfig.set(key, value)) return true;
            userConfig._data = previous;
            return false;
        }
        const keys = key.split('.');
        let obj = this._data;
        for (let i = 0; i < keys.length - 1; i++) {
            if (!(keys[i] in obj)) {
                obj[keys[i]] = {};
            }
            obj = obj[keys[i]];
        }
        const finalKey = keys[keys.length - 1];
        const hadPreviousValue = Object.prototype.hasOwnProperty.call(obj, finalKey);
        const previousValue = obj[finalKey];
        obj[finalKey] = value;
        const saved = this._save();
        if (!saved) {
            if (hadPreviousValue) obj[finalKey] = previousValue;
            else delete obj[finalKey];
        }
        return saved;
    }

    setTtsProviderConfig(businessType, value) {
        if (!Object.hasOwn(SELECTION_BUSINESSES, businessType)) {
            throw new Error('TTS 业务配置不合法');
        }
        const selection = normalizeVoiceConfig(value);
        validateBusinessProvider(selection.provider, SELECTION_BUSINESSES[businessType]);
        const previous = this.get(`tts.${businessType}`);
        if (!this.set(`tts.${businessType}`, selection)) {
            this._data.tts[businessType] = previous;
            throw new Error('TTS 业务配置保存失败');
        }
        return this.get(`tts.${businessType}`);
    }

    getTtsProviderConfig(businessType) {
        if (!Object.hasOwn(SELECTION_BUSINESSES, businessType)) {
            throw new Error('TTS 业务配置不合法');
        }
        return { ...this.get(`tts.${businessType}`, { provider: 'system', voice: null }) };
    }

    setTtsConfig(ttsConfig) {
        this.batch((data) => {
            if (ttsConfig.serviceUrl !== undefined) {
                data.tts.serviceUrl = ttsConfig.serviceUrl;
            }
            if (ttsConfig.defaultVoice !== undefined) {
                data.tts.defaultVoice = ttsConfig.defaultVoice;
            }
            if (ttsConfig.defaultSpeed !== undefined) {
                data.tts.defaultSpeed = ttsConfig.defaultSpeed;
            }
            if (ttsConfig.requestTimeoutMs !== undefined) {
                data.tts.requestTimeoutMs = ttsConfig.requestTimeoutMs;
            }
            if (ttsConfig.extraTimeoutPerPending !== undefined) {
                data.tts.extraTimeoutPerPending = ttsConfig.extraTimeoutPerPending;
            }
            if (ttsConfig.maxErrorBytes !== undefined) {
                data.tts.maxErrorBytes = ttsConfig.maxErrorBytes;
            }
        });
    }

    getTtsConfig() {
        return {
            serviceUrl: this.get('tts.serviceUrl'),
            defaultVoice: this.get('tts.defaultVoice'),
            defaultSpeed: this.get('tts.defaultSpeed'),
            requestTimeoutMs: this.get('tts.requestTimeoutMs', 20000),
            extraTimeoutPerPending: this.get('tts.extraTimeoutPerPending', 10000),
            maxErrorBytes: this.get('tts.maxErrorBytes', 65536),
            audioCacheMaxMiB: normalizeAudioCacheMaxMiB(this.get('tts.audioCacheMaxMiB', DEFAULT_MAX_MIB))
        };
    }
}

class UserConfig extends DataSnapshot {
    static defaults = {
        displayStates: {},
        deviceEvents: {}
    };

    get(key, defaultValue) {
        const keys = key.split('.');
        let value = this._data;
        for (const k of keys) {
            if (value && typeof value === 'object' && k in value) {
                value = value[k];
            } else {
                return defaultValue;
            }
        }
        return value;
    }

    set(key, value) {
        const keys = key.split('.');
        let obj = this._data;
        for (let i = 0; i < keys.length - 1; i++) {
            if (!(keys[i] in obj)) {
                obj[keys[i]] = {};
            }
            obj = obj[keys[i]];
        }
        obj[keys[keys.length - 1]] = value;
        return this._save();
    }

    getDisplayState(ip) {
        const states = this.get('displayStates', {});
        const key = ip || 'default';
        return states[key] || { ...defaultDisplayState };
    }

    // 按稳定 displayId 读取显示端状态；legacyIp 仅用于兼容一次旧版 IP 键。
    getDisplayStateById(displayId, legacyIp) {
        const states = this.get('displayStates', {});
        const key = displayId || legacyIp || 'default';
        const currentState = states[key];
        if (currentState) {
            if (displayId && currentState.displayId !== displayId) {
                const boundState = { ...currentState, displayId };
                states[displayId] = boundState;
                this.set('displayStates', states);
                return boundState;
            }
            return currentState;
        }

        const legacyState = legacyIp ? states[legacyIp] : null;
        if (displayId && legacyState && (!legacyState.displayId || legacyState.displayId === displayId)) {
            const migratedState = { ...legacyState, displayId };
            states[displayId] = migratedState;
            if (legacyIp !== displayId) {
                delete states[legacyIp];
            }
            this.set('displayStates', states);
            return migratedState;
        }

        return { ...defaultDisplayState, ...(displayId ? { displayId } : {}) };
    }

    setDisplayState(ip, state) {
        const states = this.get('displayStates', {});
        const key = ip || 'default';
        states[key] = state;
        this.set('displayStates', states);
    }

    updateDisplayState(ip, partialState) {
        const currentState = this.getDisplayState(ip);
        const newState = { ...currentState, ...partialState };
        this.setDisplayState(ip, newState);
        return newState;
    }

    // 按 displayId 更新显示端状态，保证同一 IP 上的多个显示端互不覆盖。
    updateDisplayStateById(displayId, legacyIp, partialState, options = {}) {
        const currentState = this.getDisplayStateById(displayId, legacyIp);
        const newState = {
            ...currentState,
            ...partialState,
            ...(displayId ? { displayId } : {})
        };
        const previousStates = this.get('displayStates', {});
        // 先构造副本，严格保存失败时可恢复旧表，不能污染旧显示端快照。
        const states = { ...previousStates, [displayId || legacyIp || 'default']: newState };
        const saved = this.set('displayStates', states);
        if (options.requireSave === true && !saved) {
            this._data.displayStates = previousStates;
            throw new Error('显示端状态保存失败');
        }
        return newState;
    }

    addToPlaylist(ip, media) {
        const state = this.getDisplayState(ip);
        if (!state.playlist) {
            state.playlist = [];
        }
        state.playlist.push(media);
        this.setDisplayState(ip, state);
    }

    removeFromPlaylist(ip, index) {
        const state = this.getDisplayState(ip);
        if (state.playlist && index >= 0 && index < state.playlist.length) {
            state.playlist.splice(index, 1);
            this.setDisplayState(ip, state);
        }
    }

    clearPlaylist(ip) {
        const state = this.getDisplayState(ip);
        state.playlist = [];
        this.setDisplayState(ip, state);
    }

    getPlaylist(ip) {
        const state = this.getDisplayState(ip);
        return state.playlist || [];
    }

    getAllDisplayStates() {
        return this.get('displayStates', {});
    }

    getDeviceEvents() {
        return this.get('deviceEvents', {});
    }

    getDeviceEvent(ip) {
        const events = this.getDeviceEvents();
        return events[ip] || events['default'] || { onConnect: '', onDisconnect: '' };
    }

    setDeviceEvent(ip, eventConfig) {
        const events = this.getDeviceEvents();
        events[ip] = {
            onConnect: eventConfig.onConnect !== undefined ? eventConfig.onConnect : '',
            onDisconnect: eventConfig.onDisconnect !== undefined ? eventConfig.onDisconnect : ''
        };
        this.set('deviceEvents', events);
        return events[ip];
    }

    removeDeviceEvent(ip) {
        const events = this.getDeviceEvents();
        delete events[ip];
        this.set('deviceEvents', events);
        return true;
    }
}

const config = new Config(CONFIG_FILE);
const userConfig = new UserConfig(USER_CONFIG_FILE);

// 迁移时使用同目录临时文件和原子替换，避免写入中断截断原始配置。
function saveMigrationSnapshot(snapshot) {
    const file = snapshot._filePath;
    const temporary = `${file}.media-migration-${process.pid}-${require('crypto').randomBytes(8).toString('hex')}`;
    let descriptor;
    try {
        const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600;
        descriptor = fs.openSync(temporary, 'wx', mode);
        fs.writeFileSync(descriptor, JSON.stringify(snapshot._data, null, 2), 'utf8');
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.renameSync(temporary, file);
        return true;
    } catch (error) {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        try { fs.unlinkSync(temporary); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') console.error('迁移临时文件清理失败'); }
        console.error('媒体用户配置迁移写入失败:', error.message);
        return false;
    }
}

// 先持久化用户分区再清理旧值；中断时保留两份，重启后以用户字段为准。
function migrateMediaUserConfig() {
    if (!config._loaded || !userConfig._loaded) throw new Error('配置加载失败，停止迁移媒体用户数据');
    const previous = userConfig._deepClone(userConfig._data);
    const sections = ['network', 'media'].filter(key => Object.hasOwn(config._data, key));
    if (!sections.length) return;
    for (const key of sections) {
        const legacy = config._data[key];
        const current = userConfig._data[key];
        if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy) ||
            (current !== undefined && (!current || typeof current !== 'object' || Array.isArray(current)))) {
            throw new Error(`配置分区 ${key} 格式无效，停止迁移`);
        }
        userConfig._data[key] = { ...legacy, ...(current || {}) };
    }
    if (!saveMigrationSnapshot(userConfig)) {
        userConfig._data = previous;
        throw new Error('媒体用户配置保存失败，保留旧配置');
    }
    const oldSections = Object.fromEntries(sections.map(key => [key, config._data[key]]));
    for (const key of sections) delete config._data[key];
    if (!saveMigrationSnapshot(config)) {
        Object.assign(config._data, oldSections);
        throw new Error('旧媒体配置清理失败，请重试迁移');
    }
}

// Provider凭证与独立语速留在用户配置中；业务选择和全局音量继续通过config.set进入项目权威配置。
// 对应 .src/framework/tts-provider-configuration.md 的配置保存与脱敏流程。
function getTtsProviderSettings() {
    const selections = Object.fromEntries(Object.keys(SELECTION_BUSINESSES).map(key => [key, config.getTtsProviderConfig(key)]));
    const savedProviders = userConfig.get('tts.providers', {});
    const storedProviders = savedProviders && typeof savedProviders === 'object' && !Array.isArray(savedProviders) ? savedProviders : {};
    const providers = { ...storedProviders, system: { defaultVoice: config.get('tts.defaultVoice', null), ...storedProviders.system } };
    const savedSharedParameters = config.get('tts.sharedParameters', {});
    const sharedParameters = savedSharedParameters && typeof savedSharedParameters === 'object' && !Array.isArray(savedSharedParameters)
        ? savedSharedParameters : {};
    const selectedProvider = selections.aiReplyDefault?.provider || 'system';
    const legacyProvider = storedProviders[selectedProvider] || {};
    const legacySpeed = selectedProvider === 'system'
        ? legacyProvider.defaultSpeed ?? config.get('tts.defaultSpeed', 0)
        : legacyProvider.defaultSpeed ?? 0;
    const legacyVolume = legacyProvider.defaultVolume ?? 100;
    return normalizeTtsProviderSettings({ ...selections, providers,
        upstreamConcurrency: config.get('tts.upstreamConcurrency', {}),
        defaultSpeed: sharedParameters.defaultSpeed ?? legacySpeed,
        defaultVolume: sharedParameters.defaultVolume ?? legacyVolume }, {}, { recoverLegacyModel: true });
}

function setTtsProviderSettings(patch) {
    const previous = getTtsProviderSettings();
    const previousTts = JSON.parse(JSON.stringify(config.get('tts', {})));
    const previousUserTts = JSON.parse(JSON.stringify(userConfig.get('tts', {})));
    // 对应.src/framework/qwen-api-data-repair.md：旧Qwen模型隐藏调速字段，切换到可调速模型时仍保留已存偏好。
    const savedQwenSpeed = previousUserTts.providers?.['qwen-api']?.defaultSpeed;
    const previousQwen = previous.providers['qwen-api'];
    const normalizationPrevious = previousQwen.defaultSpeed === undefined && savedQwenSpeed !== undefined
        ? { ...previous, providers: { ...previous.providers, 'qwen-api': { ...previousQwen, defaultSpeed: savedQwenSpeed } } }
        : previous;
    const candidate = normalizeTtsProviderSettings(patch, normalizationPrevious);
    const selections = Object.fromEntries(Object.keys(SELECTION_BUSINESSES).map(key => [key, candidate[key]]));
    const sharedParameters = { ...(previousTts.sharedParameters || {}) };
    delete sharedParameters.defaultSpeed;
    const nextTts = { ...previousTts, ...selections, defaultSpeed: candidate.providers.system.defaultSpeed,
        upstreamConcurrency: candidate.upstreamConcurrency,
        sharedParameters: { ...sharedParameters, defaultVolume: candidate.defaultVolume } };
    // 固定模型只作为公开元数据返回，不再作为用户可编辑配置落盘。
    const providers = Object.fromEntries(Object.entries(candidate.providers).map(([id, settings]) => {
        if (!['qwen-api', 'qwen-chat'].includes(id)) return [id, settings];
        const { model, mappedModel, ...preferences } = settings;
        return [id, preferences];
    }));
    if (!userConfig.set('tts', { ...previousUserTts, providers })) {
        userConfig._data.tts = previousUserTts;
        throw new Error('TTS Provider 用户配置保存失败');
    }
    if (!config.set('tts', nextTts)) {
        config._data.tts = previousTts;
        if (!userConfig.set('tts', previousUserTts)) {
            userConfig._data.tts = previousUserTts;
            throw new Error('TTS 业务配置保存失败，用户配置回滚失败，请检查磁盘');
        }
        throw new Error('TTS 业务配置保存失败，已恢复原配置');
    }
    return redactTtsProviderSettings(candidate);
}

// 迁移:将旧 config/config.json 中的 displayStates/deviceEvents 及 config/ 下的私人文件迁移到 ~/.config/aasc-user/
function migrateLegacyUserData() {
    const legacyDir = path.dirname(CONFIG_FILE);
    if (!fs.existsSync(USER_CONFIG_DIR)) {
        fs.mkdirSync(USER_CONFIG_DIR, { recursive: true });
    }

    // 1. config.json 内嵌的 displayStates / deviceEvents
    const configData = config._data;
    if (configData.displayStates && Object.keys(configData.displayStates).length > 0) {
        const states = userConfig.get('displayStates', {});
        Object.assign(states, configData.displayStates);
        userConfig.set('displayStates', states);
        delete configData.displayStates;
        config._save();
        console.log('[配置] 已迁移 displayStates 到 ~/.config/aasc-user/userconfig.json');
    }
    if (configData.deviceEvents && Object.keys(configData.deviceEvents).length > 0) {
        const events = userConfig.get('deviceEvents', {});
        Object.assign(events, configData.deviceEvents);
        userConfig.set('deviceEvents', events);
        delete configData.deviceEvents;
        config._save();
        console.log('[配置] 已迁移 deviceEvents 到 ~/.config/aasc-user/userconfig.json');
    }

    // 2. config/ 下按文件名平铺的私人数据文件
    const LEGACY_FILES = [
        'chat-session.json',
        'chat-commands.json',
        'chat-templates.json',
        'important-records.json',
        'reminders.json',
        'search-history.json',
        'map-positions.json',
        'media-libraries.json'
    ];
    let legacyFiles = LEGACY_FILES.slice();
    try {
        const chatHistoryFiles = fs.readdirSync(legacyDir)
            .filter(f => f.startsWith('chat-history') && f.endsWith('.json'));
        legacyFiles = [...legacyFiles, ...chatHistoryFiles];
    } catch (err) {
        // 目录不可读时跳过 chat-history 扫描,其余文件仍按名称尝试
    }
    for (const name of legacyFiles) {
        const oldPath = path.join(legacyDir, name);
        const newPath = path.join(USER_CONFIG_DIR, name);
        if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
            try {
                fs.copyFileSync(oldPath, newPath);
                const stat = fs.statSync(newPath);
                if (stat.size > 0) {
                    fs.unlinkSync(oldPath);
                    console.log(`[配置] 已迁移 ${name} 到 ~/.config/aasc-user/`);
                } else {
                    console.error(`[配置] 迁移 ${name} 失败:目标文件为空,保留原文件`);
                }
            } catch (err) {
                console.error(`[配置] 迁移 ${name} 失败:${err.message},保留原文件`);
            }
        }
    }
}

migrateMediaUserConfig();
migrateLegacyUserData();

module.exports = config;
module.exports.defaultDisplayState = defaultDisplayState;
module.exports.loadConfig = () => config;
module.exports.saveConfig = () => { config._save(); return true; };
module.exports.getConfig = () => config;
module.exports.get = (key, defaultValue) => config.get(key, defaultValue);
module.exports.set = (key, value) => config.set(key, value);
module.exports.setTtsConfig = (ttsConfig) => config.setTtsConfig(ttsConfig);
module.exports.getTtsConfig = () => config.getTtsConfig();
module.exports.getTtsProviderConfig = (businessType) => config.getTtsProviderConfig(businessType);
module.exports.setTtsProviderConfig = (businessType, value) => config.setTtsProviderConfig(businessType, value);
module.exports.getTtsProviderSettings = getTtsProviderSettings;
module.exports.getPublicTtsProviderSettings = () => redactTtsProviderSettings(getTtsProviderSettings());
module.exports.setTtsProviderSettings = setTtsProviderSettings;
module.exports.normalizeCpuAffinityConfig = (rawConfig, fallbackConfig) => normalizeCpuAffinityConfig(rawConfig, fallbackConfig);
module.exports.validateCpuAffinityPayload = (payload, fallbackConfig) => validateCpuAffinityPayload(payload, fallbackConfig);
module.exports.getDefaultDisplayBackgroundGlowConfig = () => ({ ...DEFAULT_DISPLAY_BACKGROUND_GLOW });
module.exports.normalizeDisplayBackgroundGlowConfig = (rawConfig, fallbackConfig) => (
    normalizeDisplayBackgroundGlowConfig(rawConfig, fallbackConfig)
);
module.exports.validateDisplayBackgroundGlowPayload = (payload, fallbackConfig) => (
    validateDisplayBackgroundGlowPayload(payload, fallbackConfig)
);
module.exports.getDefaultTtsBackgroundOpacity = () => DEFAULT_TTS_BACKGROUND_OPACITY;
module.exports.normalizeTtsBackgroundOpacity = (value, fallback) => normalizeTtsBackgroundOpacity(value, fallback);
module.exports.validateTtsBackgroundOpacity = value => validateTtsBackgroundOpacity(value);
module.exports.getDefaultServerPort = () => DEFAULT_SERVER_PORT;
module.exports.normalizeServerPort = (value, fallback) => normalizeServerPort(value, fallback);
module.exports.validateServerPort = value => validateServerPort(value);
module.exports.normalizeLlmDefaultModelMappings = (rawMappings, availableModelIds, reservedNames) => (
    normalizeLlmDefaultModelMappings(rawMappings, availableModelIds, reservedNames)
);
module.exports.getCpuAffinityConfig = () => normalizeCpuAffinityConfig(config.get('cpuAffinity'));
module.exports.createCpuAffinityChangedMessage = (cpuAffinity) => createCpuAffinityChangedMessage(cpuAffinity);
module.exports.createCpuConfigMessage = (cpuAffinity) => createCpuConfigMessage(cpuAffinity);
module.exports.applyCpuAffinityConfigUpdate = (options) => applyCpuAffinityConfigUpdate(options);
module.exports.normalizeControlTheme = normalizeControlTheme;
module.exports.getDisplayState = (ip) => userConfig.getDisplayState(ip);
module.exports.getDisplayStateById = (displayId, legacyIp) => userConfig.getDisplayStateById(displayId, legacyIp);
module.exports.setDisplayState = (ip, state) => userConfig.setDisplayState(ip, state);
module.exports.updateDisplayState = (ip, partialState) => userConfig.updateDisplayState(ip, partialState);
module.exports.updateDisplayStateById = (displayId, legacyIp, partialState, options) => userConfig.updateDisplayStateById(displayId, legacyIp, partialState, options);
module.exports.addToPlaylist = (ip, media) => userConfig.addToPlaylist(ip, media);
module.exports.removeFromPlaylist = (ip, index) => userConfig.removeFromPlaylist(ip, index);
module.exports.clearPlaylist = (ip) => userConfig.clearPlaylist(ip);
module.exports.getPlaylist = (ip) => userConfig.getPlaylist(ip);
module.exports.getAllDisplayStates = () => userConfig.getAllDisplayStates();
module.exports.getDeviceEvents = () => userConfig.getDeviceEvents();
module.exports.getDeviceEvent = (ip) => userConfig.getDeviceEvent(ip);
module.exports.setDeviceEvent = (ip, eventConfig) => userConfig.setDeviceEvent(ip, eventConfig);
module.exports.removeDeviceEvent = (ip) => userConfig.removeDeviceEvent(ip);
module.exports.getUserConfigDir = () => USER_CONFIG_DIR;
module.exports.getRuntimeContext = () => ({ ...RUNTIME_CONTEXT });
// 启动前修复回滚后刷新两个业务对象，避免文件已恢复但内存仍保留失败脚本的值。
module.exports.reloadForDataRepair = () => { config._load(); userConfig._load(); };
