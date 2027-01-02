const { extractOutputVideos, createOutputVideoCollector } = require('../../core/utils/chat-output-videos');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { isSentenceEnd, splitIntoSentences } = require('../../core/utils/sentence-splitter');
const { createMarkdownSentenceStream } = require('../../core/utils/markdown-speech');
const { extractOutputImages, extractOutputText, createOutputImageCollector } = require('../../core/utils/chat-output-images');
const { normalizeChatProgress } = require('../../core/utils/chat-progress');
const { equivalentResponsesFingerprint, prepareMediaImages } = require('./llm-media-context');
const { prepareChatAttachments } = require('./llm-attachment-context');

const { USER_CONFIG_DIR } = require('../../apps/server/modules/config/user-config-paths');
const {
    normalizeAgentProfile,
    normalizeChatTemplate,
    buildChatSessionKey,
    normalizeOpenAiBaseUrl
} = require('../../apps/server/modules/chat/pi-runtime-policy');
const { createInferenceMeter } = require('./llm-inference-metrics');
const { createResponsesClient } = require('./llm-responses-client');
const { createChatHistoryStore } = require('./chat-history-store');
const {
    createThinkOutputFilter,
    parseThinkOutput,
    stripThinkBlocks
} = require('./think-output-filter');

const HISTORY_DIR = USER_CONFIG_DIR;
const HISTORY_FILE_BASE = 'chat-history';
const SESSION_FILE = path.join(USER_CONFIG_DIR, 'chat-session.json');
const RESPONSES_SESSION_FILE = path.join(USER_CONFIG_DIR, 'chat-responses-sessions.json');
const COMMANDS_FILE = path.join(USER_CONFIG_DIR, 'chat-commands.json');
const IMPORTANT_FILE = path.join(USER_CONFIG_DIR, 'important-records.json');
const TEMPLATES_FILE = path.join(USER_CONFIG_DIR, 'chat-templates.json');
const MAX_MESSAGE_LENGTH = 51200;

// /api/chat/config 只允许保存聊天级字段；LLM profile 必须通过 /api/chat/profiles 管理。
// 保留旧的 URL、模型等字段，是为了兼容仍使用无 profile 配置的调用方。
const GLOBAL_CHAT_CONFIG_KEYS = Object.freeze([
    'agentBackend',
    'codexProxy',
    'apiUrl',
    'model',
    'maxTokens',
    'temperature',
    'apiKey',
    'contextCount',
    'systemPrompt',
    'promptFormat'
]);

const DEFAULT_TEMPLATES = [
    {
        id: '小爱',
        name: '小爱',
        content: '你是小爱，一个友好、活泼的智能助手。请用简洁、亲切的语言回答问题。',
        createdAt: Date.now()
    }
];

let chatConfig = {
    agentBackend: 'codex',
    codexProxy: 'http://127.0.0.1:7899',
    apiUrl: 'http://192.168.1.12:8080/v1/chat/completions',
    model: 'gpt-3.5-turbo',
    maxTokens: 1000,
    temperature: 0.7,
    apiKey: '',
    contextCount: 0,
    systemPrompt: '你是一个友好的助手，请用简洁的语言回答问题。',
    promptFormat: 'openai'
};

let llmProfiles = [];
let readChatImage = null;
let readChatAttachment = null;
let onHistoryDeleted = null;
let onHistorySaved = null;
let activeProfile = 'default';
let piRuntimeManager = null;
let codexRuntimeManager = null;
let responsesSessionStates = {};
let responsesClient = null;
let responsesClientFingerprint = '';
let localLlmTransportOptions = {
    offlineNodeMode: false,
    localLlmBaseUrl: '',
    localLlmHostnames: []
};

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

let chatHistories = {};
const MAX_HISTORY_PER_SESSION = 100;

function sessionKey(mode, target, sessionId, profileName = activeProfile, templateId = 'default') {
    return buildChatSessionKey({
        profileName,
        templateId,
        mode: mode || 'group',
        target,
        sessionId
    });
}
let chatTemplates = [];
let chatSession = {
    mode: 'group',
    privateTarget: null,
    roleTarget: null,
    privateSessionId: 'default',
    playOnControl: false,
    commandMode: true,
    sessions: {}
};
let chatCommands = {
    commands: {}
};
let importantRecords = [];
let historySaveTimer = null;
const pendingChangedHistoryFiles = new Set();
const historyStore = createChatHistoryStore({
    historyDir: HISTORY_DIR,
    timeZone: 'Asia/Shanghai',
    logger: (level, message) => {
        const output = level === 'error' ? console.error : console.log;
        output(`[Chat] ${message}`);
    }
});

function loadHistory() {
    try {
        chatHistories = {};
        for (const sourceMessage of historyStore.load()) {
            if (!sourceMessage || typeof sourceMessage !== 'object') continue;
            const msg = sourceMessage;
            if (msg.imageGeneration?.status === 'pending') {
                msg.imageGeneration = { ...msg.imageGeneration, status: 'interrupted' };
                const notice = '图片生成被服务重启中断，请重新发起。';
                msg.content = msg.imageGeneration.source === 'main' && msg.content && msg.content !== '正在生成图片…'
                    ? `${msg.content}\n${notice}` : notice;
                pendingChangedHistoryFiles.add(historyStore.getHistoryFileName(msg));
            }
            if(msg.videoGeneration?.status==='pending'&&!msg.videoGeneration.taskId) {
                msg.videoGeneration={...msg.videoGeneration,status:'interrupted'};
                msg.content=[msg.content,'视频生成被服务重启中断；没有上游任务标识，未重复提交。'].filter(Boolean).join('\n');
                pendingChangedHistoryFiles.add(historyStore.getHistoryFileName(msg));
            }
            // 旧消息没有 profile/template 时归入启动时的当前 profile/default 模板。
            if (!msg.sessionId) msg.sessionId = 'default';
            if (!msg.profileName) msg.profileName = activeProfile;
            if (!msg.templateId) msg.templateId = 'default';
            const key = sessionKey(
                msg.mode,
                msg.target,
                msg.sessionId,
                msg.profileName,
                msg.templateId
            );
            if (!chatHistories[key]) chatHistories[key] = [];
            chatHistories[key].push(msg);
        }

        if (pendingChangedHistoryFiles.size) flushHistorySave();
        const total = Object.values(chatHistories).reduce((s, a) => s + a.length, 0);
        console.log(`[Chat] 已加载 ${total} 条历史记录 (${Object.keys(chatHistories).length} 个会话)`);
    } catch (err) {
        console.error('[Chat] 加载历史记录失败:', err.message);
        chatHistories = {};
    }
}

function getAllHistoryMessages() {
    return Object.values(chatHistories).flat();
}

function flushHistorySave() {
    if (historySaveTimer) {
        clearTimeout(historySaveTimer);
        historySaveTimer = null;
    }
    if (pendingChangedHistoryFiles.size === 0 && getAllHistoryMessages().length === 0) return true;
    try {
        historyStore.ensurePreviousDayBackup();
        historyStore.saveSnapshot(getAllHistoryMessages(), {
            changedFiles: Array.from(pendingChangedHistoryFiles)
        });
        pendingChangedHistoryFiles.clear();
        try { onHistorySaved?.(); } catch { /* 文件已成功保存，清理通知失败不改变保存结果。 */ }
        return true;
    } catch (err) {
        console.error('[Chat] 保存历史记录失败:', err.message);
        return false;
    }
}

function saveHistory(changedFiles = []) {
    for (const fileName of changedFiles) {
        pendingChangedHistoryFiles.add(fileName);
    }
    if (historySaveTimer) {
        clearTimeout(historySaveTimer);
    }
    historySaveTimer = setTimeout(flushHistorySave, 2000);
}

function trimHistory() {
    for (const key of Object.keys(chatHistories)) {
        // 临时聊天现为连续记录；旧会话 ID 仍在同一历史桶中，不能按条数静默删除。
        if (chatHistories[key][0]?.mode === 'temporary') continue;
        if (chatHistories[key].length > MAX_HISTORY_PER_SESSION) {
            chatHistories[key] = chatHistories[key].slice(-MAX_HISTORY_PER_SESSION);
        }
    }
}

/**
 * 按临时会话组清理过旧历史，保留当前会话和最近若干个已结束会话。
 * 临时会话的 sessionId 是服务端生成的全局会话 ID，因此同一组消息可能分布在不同 profile/template 键中，
 * 清理时必须先按 sessionId 汇总，再同步过滤所有历史桶，避免只删除一半消息。
 */
function pruneHistorySessions(options = {}) {
    const mode = options.mode || 'temporary';
    const maxHistoricalSessions = Math.max(1, Math.round(Number(options.maxHistoricalSessions) || 10));
    const currentSessionId = String(options.currentSessionId || '').trim();
    const sessionLatestAt = new Map();
    for (const message of getAllHistoryMessages()) {
        if (message?.mode !== mode) continue;
        const sessionId = String(message.sessionId || '').trim();
        if (!sessionId) continue;
        const timestamp = Number(message.timestamp || 0);
        sessionLatestAt.set(sessionId, Math.max(sessionLatestAt.get(sessionId) || 0, timestamp));
    }

    const historicalSessionIds = [...sessionLatestAt.entries()]
        .filter(([sessionId]) => sessionId !== currentSessionId)
        .sort((left, right) => left[1] - right[1])
        .slice(-maxHistoricalSessions)
        .map(([sessionId]) => sessionId);
    const retainedSessionIds = new Set(historicalSessionIds);
    if (currentSessionId) retainedSessionIds.add(currentSessionId);

    const affectedFiles = new Set();
    let removedCount = 0;
    for (const [key, messages] of Object.entries(chatHistories)) {
        const keptMessages = messages.filter(message => {
            if (message?.mode !== mode) return true;
            const keep = retainedSessionIds.has(String(message.sessionId || '').trim());
            if (!keep) {
                removedCount += 1;
                affectedFiles.add(historyStore.getHistoryFileName(message));
            }
            return keep;
        });
        if (keptMessages.length === 0) {
            delete chatHistories[key];
        } else {
            chatHistories[key] = keptMessages;
        }
    }
    if (removedCount > 0) saveHistory([...affectedFiles]);
    return { removedCount, retainedSessionIds: [...retainedSessionIds] };
}

function init(config = {}, options = {}) {
    if(options.onHistoryDeleted!==undefined)onHistoryDeleted=options.onHistoryDeleted;
    if(options.onHistorySaved!==undefined)onHistorySaved=options.onHistorySaved;
    if (options.readChatImage !== undefined) readChatImage = options.readChatImage;
    if (options.readChatAttachment !== undefined) readChatAttachment = options.readChatAttachment;
    localLlmTransportOptions = normalizeLocalLlmTransportOptions(options);
    if (options.piRuntimeManager !== undefined) {
        piRuntimeManager = options.piRuntimeManager;
    }
    if (options.codexRuntimeManager !== undefined) {
        codexRuntimeManager = options.codexRuntimeManager;
    }
    if (config.agentBackend === 'codex' || config.agentBackend === 'claude') chatConfig.agentBackend = config.agentBackend;
    if (config.codexProxy !== undefined) chatConfig.codexProxy = config.codexProxy;
    if (config.apiUrl) chatConfig.apiUrl = config.apiUrl;
    if (config.model) chatConfig.model = config.model;
    if (config.maxTokens) chatConfig.maxTokens = config.maxTokens;
    if (config.temperature) chatConfig.temperature = config.temperature;
    if (config.systemPrompt) chatConfig.systemPrompt = config.systemPrompt;
    const legacyProtocol = normalizeProfileProtocol(config.protocol);
    if (config.llmProfiles) {
        llmProfiles = config.llmProfiles.map((profile) => normalizeLlmProfile(profile, legacyProtocol));
    } else {
        llmProfiles = [normalizeLlmProfile({
            name: 'default',
            protocol: legacyProtocol,
            apiUrl: chatConfig.apiUrl,
            model: chatConfig.model,
            maxTokens: chatConfig.maxTokens,
            temperature: chatConfig.temperature,
            apiKey: chatConfig.apiKey,
            contextCount: chatConfig.contextCount,
            promptFormat: chatConfig.promptFormat,
            mode: 'llm'
        })];
    }
    if (config.activeProfile && llmProfiles.some(p => p.name === config.activeProfile)) {
        activeProfile = config.activeProfile;
        applyProfile(activeProfile);
    } else {
        activeProfile = llmProfiles[0] ? llmProfiles[0].name : 'default';
        applyProfile(activeProfile);
    }
    try {
        historyStore.ensurePreviousDayBackup();
    } catch (error) {
        console.error('[Chat] 创建 aasc-user 上一天配置快照失败:', error.message);
    }
    loadHistory();
    loadResponsesSessionState();
    loadSession();
    ensureDefaultSessions();
    loadCommands();
    loadTemplates();
    loadImportantRecords();
}

function applyProfile(name) {
    const profile = llmProfiles.find(p => p.name === name);
    if (profile) {
        chatConfig.apiUrl = profile.apiUrl;
        chatConfig.model = profile.model;
        chatConfig.apiKey = profile.apiKey || '';
        if (profile.maxTokens) chatConfig.maxTokens = profile.maxTokens;
        if (profile.temperature !== undefined) chatConfig.temperature = profile.temperature;
        if (profile.contextCount !== undefined) chatConfig.contextCount = profile.contextCount;
        if (profile.promptFormat !== undefined) chatConfig.promptFormat = profile.promptFormat;
        chatConfig.mode = profile.mode || 'llm';
        chatConfig.backend = profile.backend || null;
        activeProfile = profile.name;
    }
}

/**
 * 将 profile 中的调用协议归一化为服务端支持的两个值。
 * 旧配置没有 profile.protocol 时，使用启动配置里的旧全局协议作为一次性迁移来源。
 *
 * @param {object} profile 原始 LLM profile
 * @param {string} fallbackProtocol 缺少协议时的回退值
 * @returns {object} 规范化后的 LLM profile
 */
function normalizeLlmProfile(profile = {}, fallbackProtocol = 'openai-responses') {
    const normalized = normalizeAgentProfile(profile);
    normalized.protocol = normalizeProfileProtocol(normalized.protocol, fallbackProtocol);
    for (const [key, label, defaultValue] of [['supportsImageUpload', '支持上传图片', true], ['supportsVideoUpload', '支持上传视频', false]]) {
        if (profile[key] !== undefined && typeof profile[key] !== 'boolean') throw new Error(`${label}必须为布尔值`);
        normalized[key] = profile[key] ?? defaultValue;
    }
    return normalized;
}

function normalizeProfileProtocol(protocol, fallbackProtocol = 'openai-responses') {
    if (protocol === 'openai-completions') return 'openai-completions';
    if (protocol === 'openai-responses') return 'openai-responses';
    return fallbackProtocol === 'openai-completions' ? 'openai-completions' : 'openai-responses';
}

function getActiveProfileConfig() {
    return llmProfiles.find((profile) => profile.name === activeProfile) || chatConfig;
}

function loadTemplates() {
    try {
        if (fs.existsSync(TEMPLATES_FILE)) {
            const data = fs.readFileSync(TEMPLATES_FILE, 'utf8');
            chatTemplates = JSON.parse(data).map(normalizeChatTemplate);
            console.log(`[Chat] 已加载 ${chatTemplates.length} 个模板`);
        } else {
            chatTemplates = DEFAULT_TEMPLATES.map(normalizeChatTemplate);
            saveTemplates();
            console.log(`[Chat] 已创建默认模板`);
        }
    } catch (err) {
        console.error('[Chat] 加载模板失败:', err.message);
        chatTemplates = DEFAULT_TEMPLATES.map(normalizeChatTemplate);
    }
}

function saveTemplates() {
    try {
        const dir = path.dirname(TEMPLATES_FILE);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(TEMPLATES_FILE, JSON.stringify(chatTemplates, null, 2), 'utf8');
    } catch (err) {
        console.error('[Chat] 保存模板失败:', err.message);
    }
}

function loadSession() {
    try {
        if (fs.existsSync(SESSION_FILE)) {
            const data = fs.readFileSync(SESSION_FILE, 'utf8');
            chatSession = { ...chatSession, ...JSON.parse(data) };
            console.log('[Chat] 已加载会话状态');
        }
    } catch (err) {
        console.error('[Chat] 加载会话状态失败:', err.message);
    }
}

function normalizeLocalLlmTransportOptions(options = {}) {
    const hostnames = Array.isArray(options.localLlmHostnames)
        ? options.localLlmHostnames
        : [];
    return {
        offlineNodeMode: options.offlineNodeMode === true,
        localLlmBaseUrl: normalizeOpenAiBaseUrl(options.localLlmBaseUrl || ''),
        localLlmHostnames: hostnames
            .map((hostname) => String(hostname || '').trim().toLowerCase())
            .filter(Boolean)
    };
}

function isLocalLlmGatewayUrl(configuredBaseUrl, runtimeOptions) {
    if (!runtimeOptions.localLlmBaseUrl) return false;
    try {
        const configuredUrl = new URL(configuredBaseUrl);
        const localUrl = new URL(runtimeOptions.localLlmBaseUrl);
        // 桌面 Node min 没有 Offline 标记。以启动时确定的回环监听地址为准，
        // 只匹配同端口的本机标准接口，避免把自定义代理路径或外部请求转到本机。
        if (!LOOPBACK_HOSTNAMES.has(localUrl.hostname) ||
            !['http:', 'https:'].includes(localUrl.protocol) ||
            !['http:', 'https:'].includes(configuredUrl.protocol)) return false;
        if (!runtimeOptions.offlineNodeMode) {
            if (configuredUrl.username || configuredUrl.password || configuredUrl.search || configuredUrl.hash) return false;
            if (configuredUrl.pathname !== localUrl.pathname && configuredUrl.pathname !== `${localUrl.pathname}/responses`) return false;
        }
        const configuredPort = configuredUrl.port || (configuredUrl.protocol === 'https:' ? '443' : '80');
        const localPort = localUrl.port || (localUrl.protocol === 'https:' ? '443' : '80');
        if (configuredPort !== localPort) return false;
        const hostname = configuredUrl.hostname.toLowerCase();
        return LOOPBACK_HOSTNAMES.has(hostname)
            || runtimeOptions.localLlmHostnames?.includes(hostname) === true;
    } catch (error) {
        return false;
    }
}

function normalizeChatTransport(profile = {}, runtimeOptions = localLlmTransportOptions) {
    const protocol = normalizeProfileProtocol(profile.protocol);
    const configuredBaseUrl = normalizeOpenAiBaseUrl(profile.apiUrl || '');
    if (!isLocalLlmGatewayUrl(configuredBaseUrl, runtimeOptions)) {
        return {
            protocol,
            baseUrl: configuredBaseUrl
        };
    }

    const localBaseUrl = runtimeOptions.localLlmBaseUrl;
    const localUrl = new URL(localBaseUrl);
    return {
        protocol,
        baseUrl: localBaseUrl,
        requestUrl: `${localBaseUrl}/chat/completions`,
        requestOptions: localUrl.protocol === 'https:'
            ? { rejectUnauthorized: false }
            : {},
        local: true
    };
}

function loadResponsesSessionState() {
    try {
        if (!fs.existsSync(RESPONSES_SESSION_FILE)) {
            responsesSessionStates = {};
            return;
        }
        const parsed = JSON.parse(fs.readFileSync(RESPONSES_SESSION_FILE, 'utf8'));
        responsesSessionStates = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
        console.error('[Chat] 加载 Responses 会话状态失败:', error.message);
        responsesSessionStates = {};
    }
}

function saveResponsesSessionState() {
    try {
        const dir = path.dirname(RESPONSES_SESSION_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const tempFile = `${RESPONSES_SESSION_FILE}.${process.pid}.tmp`;
        fs.writeFileSync(tempFile, JSON.stringify(responsesSessionStates, null, 2), { encoding: 'utf8', mode: 0o600 });
        fs.chmodSync(tempFile, 0o600);
        fs.renameSync(tempFile, RESPONSES_SESSION_FILE);
        fs.chmodSync(RESPONSES_SESSION_FILE, 0o600);
    } catch (error) {
        console.error('[Chat] 保存 Responses 会话状态失败:', error.message);
    }
}

function getResponsesClient(profile = getActiveProfileConfig()) {
    const transport = normalizeChatTransport(profile);
    const fingerprint = `${profile.name || activeProfile}\n${transport.baseUrl}\n${JSON.stringify(transport.requestOptions || {})}\n${profile.apiKey || ''}`;
    if (!responsesClient || responsesClientFingerprint !== fingerprint) {
        responsesClient = createResponsesClient({
            baseUrl: transport.baseUrl,
            apiKey: profile.apiKey || '',
            requestOptions: transport.requestOptions
        });
        responsesClientFingerprint = fingerprint;
    }
    return responsesClient;
}

function getResponsesSessionKey(options = {}) {
    const templateId = options.templateTarget || options.useTemplate || 'default';
    return sessionKey(
        options.mode,
        options.target,
        options.sessionId || chatSession.privateSessionId,
        activeProfile,
        templateId
    );
}

function getResponsesFingerprint(options = {}, profile = getActiveProfileConfig()) {
    const transport = normalizeChatTransport(profile);
    return JSON.stringify({
        profileName: profile.name || activeProfile,
        templateId: options.templateTarget || options.useTemplate || 'default',
        systemPrompt: options.systemPromptIdentity ?? options.systemPrompt ?? chatConfig.systemPrompt ?? '',
        model: profile.model || chatConfig.model,
        promptFormat: profile.promptFormat || chatConfig.promptFormat || 'openai',
        protocol: normalizeChatTransport(profile).protocol,
        apiUrl: transport.baseUrl
    });
}

function buildResponsesPayload({ messages, userMessage, state, fingerprint, model, maxTokens, temperature, stream = false, currentInput }) {
    const reusable = state
        && equivalentResponsesFingerprint(state.fingerprint, fingerprint)
        && (state.latestResponseId || state.conversationId);
    const lastUser = Array.isArray(messages) ? [...messages].reverse().find(message => message.role === 'user') : null;
    const media = Array.isArray(lastUser?.content) ? lastUser.content.filter(part => ['input_image', 'image_url'].includes(part?.type)) : [];
    const incremental = currentInput || [{ role: 'user', content: media.length
        ? [{ type: 'input_text', text: userMessage }, ...media] : userMessage }];
    const payload = {
        model,
        input: reusable ? incremental : messages,
        max_output_tokens: maxTokens,
        temperature,
        stream: Boolean(stream)
    };
    if (reusable && state.latestResponseId) {
        payload.previous_response_id = state.latestResponseId;
    } else if (reusable && state.conversationId) {
        payload.conversation = state.conversationId;
    }
    return payload;
}

function extractResponsesText(response) {
    if (typeof response?.output_text === 'string' && response.output_text.trim()) return response.output_text;
    if (!Array.isArray(response?.output)) return '';
    return response.output.flatMap((item) => Array.isArray(item?.content) ? item.content : [])
        .filter((item) => item?.type === 'output_text' && typeof item.text === 'string')
        .map((item) => item.text)
        .join('');
}

function saveResponseReference(sessionKeyValue, response, fingerprint, sentImageIds = []) {
    const conversationId = response?.conversation?.id || response?.conversation_id;
    const responseId = response?.id;
    if (!conversationId && !responseId) return;
    responsesSessionStates[sessionKeyValue] = {
        conversationId: conversationId || responsesSessionStates[sessionKeyValue]?.conversationId || '',
        latestResponseId: responseId || responsesSessionStates[sessionKeyValue]?.latestResponseId || '',
        model: response?.model || chatConfig.model,
        fingerprint,
        sentImageIds,
        updatedAt: Date.now()
    };
    saveResponsesSessionState();
}

function clearResponseReference(sessionKeyValue) {
    if (!responsesSessionStates[sessionKeyValue]) return;
    delete responsesSessionStates[sessionKeyValue];
    saveResponsesSessionState();
}

function clearResponseReferencesForScope(scope) {
    // 会话键的各字段已编码，按完整尾段匹配可跨 profile/template 清理且不误伤同名会话。
    const parts = scope.mode === 'private'
        ? [scope.mode, scope.target, scope.sessionId] : [scope.mode];
    const suffix = `:${parts.map(value => encodeURIComponent(value).replace(/%/gu, '~')).join(':')}`;
    const matchingKeys = Object.keys(responsesSessionStates).filter(key => key.endsWith(suffix));
    if (!matchingKeys.length) return;
    for (const key of matchingKeys) delete responsesSessionStates[key];
    saveResponsesSessionState();
}

function canRebuildResponsesSession(error) {
    return error?.statusCode === 404
        || ['conversation_not_found', 'response_not_found', 'doubao_session_uncertain'].includes(error?.code);
}

function isResponsesTransportInterrupted(error) {
    return ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'responses_stream_interrupted'].includes(error?.code)
        || error?.message === 'socket hang up';
}

async function requestResponsesWithRecovery(context) {
    const client = context.client || getResponsesClient(context.profile);
    const request = buildResponsesPayload(context);
    try {
        return await client.request(request, { signal: context.signal, requestOptions: { signal: context.signal } });
    } catch (error) {
        // 只有确实携带旧上游引用的请求才需要重建；首轮失败不能重复发送。
        if (!(request.previous_response_id || request.conversation) || !canRebuildResponsesSession(error)) throw error;
        clearResponseReference(context.sessionKey);
        context.signal?.throwIfAborted();
        if (context.rebuildMessages) Object.assign(context, await context.rebuildMessages());
        return client.request(buildResponsesPayload({ ...context, state: null }), { signal: context.signal, requestOptions: { signal: context.signal } });
    }
}

async function streamResponsesWithRecovery(context, onEvent) {
    const client = context.client || getResponsesClient(context.profile);
    const request = buildResponsesPayload(context);
    let receivedOutput = false;
    try {
        await client.stream(request, (event) => {
            if (['response.output_text.delta', 'response.output_images', 'response.image_generation_call.in_progress', 'response.output_videos'].includes(event?.type)
                || event?.type === 'response.output_item.added' && event.item?.type === 'image_generation_call'
                || extractOutputImages(event?.item || event?.response).length || extractOutputVideos(event?.item || event?.response).length) receivedOutput = true;
            onEvent(event);
        }, { signal: context.signal, requestOptions: { signal: context.signal } });
    } catch (error) {
        const hasReference = Boolean(request.previous_response_id || request.conversation);
        const invalidReference = hasReference && canRebuildResponsesSession(error);
        const interrupted = isResponsesTransportInterrupted(error);
        if (!invalidReference && !interrupted) throw error;
        // 断连时上游是否接收并完成本轮无法确定；清除旧引用，下轮使用完整本地历史。
        if (hasReference) clearResponseReference(context.sessionKey);
        if (receivedOutput || context.signal?.aborted) throw error;
        // 尚无正文时最多重试一次；新会话使用已构造的完整历史，避免依赖可能失效的引用。
        if (interrupted) await new Promise(resolve => setTimeout(resolve, 300));
        context.signal?.throwIfAborted();
        if (context.rebuildMessages) Object.assign(context, await context.rebuildMessages());
        await client.stream(buildResponsesPayload({ ...context, state: null }), onEvent,
            { signal: context.signal, requestOptions: { signal: context.signal } });
    }
}

function saveSession() {
    try {
        const dir = path.dirname(SESSION_FILE);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(SESSION_FILE, JSON.stringify(chatSession, null, 2), 'utf8');
    } catch (err) {
        console.error('[Chat] 保存会话状态失败:', err.message);
    }
}

function ensureDefaultSessions() {
    if (!chatSession.sessions) {
        chatSession.sessions = {};
    }
}

/**
 * 规范化会话元数据并按会话 ID 去重。
 * 会话列表用于控制端展示，不能因为旧客户端传入异常条目而污染持久化状态。
 */
function normalizeSessionEntries(entries) {
    if (!Array.isArray(entries)) return [];

    const normalized = [];
    const seenIds = new Set();
    for (const entry of entries) {
        const id = String(entry?.id || '').trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        normalized.push({ ...entry, id });
    }
    return normalized;
}

/**
 * 合并客户端快照与服务端会话列表。
 * 客户端可能在异步加载完成前保存，此时 incoming 可能只有 default，不能删除已有会话。
 */
function mergeSessionEntries(existing = [], incoming = []) {
    const merged = new Map();
    for (const entry of normalizeSessionEntries(existing)) {
        merged.set(entry.id, entry);
    }
    for (const entry of normalizeSessionEntries(incoming)) {
        merged.set(entry.id, { ...merged.get(entry.id), ...entry });
    }
    return [...merged.values()];
}

/**
 * 从私聊历史补回丢失的会话元数据。
 * 历史消息没有保存会话名称时只能使用 sessionId 作为临时显示名称，但聊天内容不会丢失。
 */
function recoverSessionsFromHistory(target, sessions = [], historyItems = Object.values(chatHistories).flat()) {
    const recovered = mergeSessionEntries(sessions, []);
    const knownIds = new Set(recovered.map(session => session.id));
    const targetMessages = (Array.isArray(historyItems) ? historyItems : [])
        .filter(message => (
            message?.mode === 'private'
            && message.target === target
            && String(message.sessionId || 'default').trim()
        ))
        .sort((left, right) => (left.timestamp || 0) - (right.timestamp || 0));

    for (const message of targetMessages) {
        const sessionId = String(message.sessionId || 'default').trim();
        if (knownIds.has(sessionId)) continue;
        recovered.push({
            id: sessionId,
            name: sessionId === 'default' ? '默认会话' : sessionId,
            createdAt: message.timestamp || Date.now()
        });
        knownIds.add(sessionId);
    }

    if (!knownIds.has('default')) {
        recovered.unshift({ id: 'default', name: '默认会话', createdAt: Date.now() });
    }
    return recovered;
}

/**
 * 汇总所有目标的私聊会话。
 *
 * 会话元数据通常保存在 chatSession.sessions 中，但历史记录中可能存在
 * 元数据丢失后仍可恢复的 sessionId，因此这里同时扫描两类来源。该函数
 * 只构造返回值，不改变当前会话状态，适合被只读接口调用。
 */
function flattenSessionEntries(sessionMap = {}, historyItems = getAllHistoryMessages()) {
    const source = sessionMap && typeof sessionMap === 'object' && !Array.isArray(sessionMap)
        ? sessionMap
        : {};
    const history = Array.isArray(historyItems) ? historyItems : [];
    const targets = new Set(Object.keys(source).filter(target => String(target).trim()));

    for (const message of history) {
        if (message?.mode !== 'private' || !String(message.target || '').trim()) continue;
        targets.add(String(message.target).trim());
    }

    return [...targets]
        .sort((left, right) => left.localeCompare(right, 'zh-CN'))
        .flatMap(target => recoverSessionsFromHistory(target, source[target] || [], history)
            .map(session => ({ ...session, mode: 'private', target })));
}

function listAllSessions() {
    return flattenSessionEntries(chatSession.sessions, getAllHistoryMessages());
}

function loadCommands() {
    try {
        if (fs.existsSync(COMMANDS_FILE)) {
            const data = fs.readFileSync(COMMANDS_FILE, 'utf8');
            chatCommands = { ...chatCommands, ...JSON.parse(data) };
            console.log('[Chat] 已加载自定义指令');
        }
    } catch (err) {
        console.error('[Chat] 加载自定义指令失败:', err.message);
    }
}

function saveCommands() {
    try {
        const dir = path.dirname(COMMANDS_FILE);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(COMMANDS_FILE, JSON.stringify(chatCommands, null, 2), 'utf8');
    } catch (err) {
        console.error('[Chat] 保存自定义指令失败:', err.message);
    }
}

function loadImportantRecords() {
    try {
        if (fs.existsSync(IMPORTANT_FILE)) {
            const data = fs.readFileSync(IMPORTANT_FILE, 'utf8');
            importantRecords = JSON.parse(data);
            console.log(`[Chat] 已加载 ${importantRecords.length} 条重要记录`);
        }
    } catch (err) {
        console.error('[Chat] 加载重要记录失败:', err.message);
        importantRecords = [];
    }
}

function saveImportantRecords() {
    try {
        const dir = path.dirname(IMPORTANT_FILE);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(IMPORTANT_FILE, JSON.stringify(importantRecords, null, 2), 'utf8');
    } catch (err) {
        console.error('[Chat] 保存重要记录失败:', err.message);
    }
}

function getConfig() {
    return {
        ...chatConfig,
        llmProfiles: llmProfiles.map(p => ({ ...p })),
        activeProfile
    };
}

/**
 * 从聊天配置请求中提取全局字段。
 * 外部聊天设置保存可能收到上一次响应中的完整 config，必须在运行时和持久化前
 * 丢弃 llmProfiles、activeProfile 及其他 profile 字段，避免外部保存改写协议配置。
 *
 * @param {object} input 原始聊天配置请求
 * @returns {object} 只包含全局聊天字段的副本
 */
function pickGlobalChatConfig(input = {}) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    return GLOBAL_CHAT_CONFIG_KEYS.reduce((result, key) => {
        if (Object.prototype.hasOwnProperty.call(source, key)) {
            result[key] = source[key];
        }
        return result;
    }, {});
}

function setConfig(newConfig) {
    if (newConfig.agentBackend !== undefined) {
        if (newConfig.agentBackend !== 'codex' && newConfig.agentBackend !== 'claude') {
            throw new Error('Agent 后端不合法');
        }
        chatConfig.agentBackend = newConfig.agentBackend;
    }
    if (newConfig.codexProxy !== undefined) chatConfig.codexProxy = String(newConfig.codexProxy || '');
    if (newConfig.apiUrl !== undefined) chatConfig.apiUrl = newConfig.apiUrl;
    if (newConfig.model !== undefined) chatConfig.model = newConfig.model;
    if (newConfig.maxTokens !== undefined) chatConfig.maxTokens = newConfig.maxTokens;
    if (newConfig.temperature !== undefined) chatConfig.temperature = newConfig.temperature;
    if (newConfig.apiKey !== undefined) chatConfig.apiKey = newConfig.apiKey;
    if (newConfig.contextCount !== undefined) chatConfig.contextCount = newConfig.contextCount;
    if (newConfig.systemPrompt !== undefined) chatConfig.systemPrompt = newConfig.systemPrompt;
    if (newConfig.promptFormat !== undefined) chatConfig.promptFormat = newConfig.promptFormat;
    if (newConfig.llmProfiles !== undefined) {
        const legacyProtocol = normalizeProfileProtocol(newConfig.protocol);
        llmProfiles = newConfig.llmProfiles.map((profile) => normalizeLlmProfile(profile, legacyProtocol));
    }
    if (newConfig.activeProfile !== undefined) {
        activeProfile = newConfig.activeProfile;
        applyProfile(activeProfile);
    }
    return getConfig();
}

function getProfiles() {
    return llmProfiles.map(p => ({ ...p }));
}

function setProfiles(profiles) {
    llmProfiles = (profiles || []).map((profile) => normalizeLlmProfile(profile));
    if (!llmProfiles.some(p => p.name === activeProfile)) {
        activeProfile = llmProfiles[0] ? llmProfiles[0].name : 'default';
    }
    applyProfile(activeProfile);
    return getProfiles();
}

function switchProfile(name) {
    const profile = llmProfiles.find(p => p.name === name);
    if (!profile) return false;
    activeProfile = name;
    applyProfile(name);
    return true;
}

function getActiveProfile() {
    return activeProfile;
}

function getProfileByName(name) {
    const profile = llmProfiles.find(p => p.name === name);
    return profile ? { ...profile } : null;
}

function getTemplates() {
    return [...chatTemplates];
}

function setTemplates(templates, options = {}) {
    chatTemplates = (templates || []).map(normalizeChatTemplate);
    if (options.persist !== false) {
        saveTemplates();
    }
    return getTemplates();
}

function addTemplate(template) {
    const normalized = normalizeChatTemplate(template);
    const existing = chatTemplates.find(t => t.name === normalized.name);
    if (existing) {
        existing.content = normalized.content;
        existing.permissionProfile = normalized.permissionProfile;
        // 兼容旧控制端：未提交TTS字段时保留已有声音；提交空对象才显式恢复继承。
        if (Object.hasOwn(normalized, 'tts')) existing.tts = normalized.tts;
        existing.updatedAt = Date.now();
    } else {
        chatTemplates.push({
            id: normalized.id || normalized.name,
            name: normalized.name,
            content: normalized.content,
            permissionProfile: normalized.permissionProfile,
            tts: normalized.tts,
            createdAt: Date.now()
        });
    }
    saveTemplates();
    return getTemplates();
}

function removeTemplate(name) {
    chatTemplates = chatTemplates.filter(t => t.name !== name);
    saveTemplates();
    return getTemplates();
}

function getTemplateByName(name) {
    return chatTemplates.find(t => t.name === name || t.id === name);
}

function getGroupSystemPrompt() {
    const basePrompt = chatConfig.systemPrompt || '';
    const rolePrompts = chatTemplates
        .filter(template => template && template.name && template.content)
        .map(template => `角色「${template.name}」的设定：\n${template.content}`)
        .join('\n\n');
    if (!rolePrompts) return basePrompt;

    return [
        basePrompt,
        '以下是当前群聊中的全部角色设定，请综合这些角色设定理解并回答用户。',
        rolePrompts
    ].filter(Boolean).join('\n\n');
}

/**
 * 构造临时会话的单角色系统提示词。
 * 临时会话由服务端保存唤醒到的角色名，不能重新使用群聊的全部角色定义，
 * 否则控制端切换角色后，旧角色的设定仍可能被带入下一轮请求。
 */
function getTemplateSystemPrompt(templateName) {
    const basePrompt = chatConfig.systemPrompt || '';
    const template = getTemplateByName(templateName);
    if (!template?.name || !template.content) return basePrompt;

    return [
        basePrompt,
        `当前临时对话角色为「${template.name}」，只使用该角色设定回答。`,
        `角色「${template.name}」的设定：\n${template.content}`
    ].filter(Boolean).join('\n\n');
}

function filterHistoryByScope(messages, options = {}) {
    const source = Array.isArray(messages) ? messages : [];
    const hasScope = ['mode', 'target', 'sessionId'].some((key) => (
        Object.prototype.hasOwnProperty.call(options, key)
    ));
    if (!hasScope) return [...source];

    const mode = options.mode || 'group';
    const target = options.target || null;
    const sessionId = options.sessionId || (mode === 'private' ? 'default' : null);

    return source.filter((message) => {
        const messageMode = message?.mode || 'group';
        if (mode === 'group') {
            return messageMode === 'group';
        }
        if (mode === 'private') {
            return messageMode === 'private'
                && (message.target || null) === target
                && (message.sessionId || 'default') === sessionId;
        }
        if (mode === 'role') {
            return messageMode === 'role' && (!target || message.target === target);
        }
        if (mode === 'temporary') {
            return messageMode === 'temporary'
                && (!target || message.target === target)
                && (!sessionId || (message.sessionId || 'default') === sessionId);
        }
        return messageMode === mode
            && (!target || message.target === target)
            && (!sessionId || (message.sessionId || 'default') === sessionId);
    });
}

function getHistory() {
    // 兼容旧的静态契约和无参数调用；显示端通过可选首参数请求保留 think。
    const options = arguments[0] && typeof arguments[0] === 'object' ? arguments[0] : {};
    const preserveThink = options.preserveThink === true;
    const all = [];
    for (const messages of Object.values(chatHistories)) {
        // 历史展示不能绑定当前 profile：切换/恢复模型配置后，旧消息仍然是有效记录。
        // LLM 上下文仍由 getHistoryForOptions() 按 profile 隔离，这里只负责控制端历史展示。
        all.push(...messages);
    }
    const scoped = filterHistoryByScope(all, options);
    scoped.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    return scoped.map((message) => {
        if (!preserveThink && message.role === 'assistant' && typeof message.content === 'string') {
            const content = stripThinkBlocks(message.content);
            return content === message.content ? message : { ...message, content };
        }
        if (!preserveThink && typeof message.assistant === 'string') {
            const assistant = stripThinkBlocks(message.assistant);
            return assistant === message.assistant ? message : { ...message, assistant };
        }
        return message;
    });
}

function validateHistoryScope(options = {}) {
    const mode = options.mode || null;
    const target = options.target || null;
    const sessionId = options.sessionId || null;
    // 群聊和临时会话没有私聊会话 ID；兼容旧控制端统一携带 default 的请求字段。
    if (['group', 'temporary'].includes(mode) && !target) {
        return { mode, target: null, sessionId: null };
    }
    if (mode === 'private' && target && sessionId) {
        return { mode: 'private', target, sessionId };
    }
    throw new Error('必须指定群聊或具体私聊会话');
}

function clearHistory(options = {}) {
    const scope = validateHistoryScope(options);
    const affectedFile = scope.mode === 'private'
        ? historyStore.getHistoryFileName({ mode: 'private', target: scope.target })
        : historyStore.getHistoryFileName({ mode: 'group' });
    historyStore.ensurePreviousDayBackup();
    for (const key of Object.keys(chatHistories)) {
        chatHistories[key] = chatHistories[key].filter(message => {
            if (scope.mode === 'group') return (message.mode || 'group') !== 'group';
            if (scope.mode === 'temporary') return message.mode !== 'temporary';
            return !(
                message.mode === 'private'
                && message.target === scope.target
                && (message.sessionId || 'default') === scope.sessionId
            );
        });
        if (chatHistories[key].length === 0) delete chatHistories[key];
    }
    saveHistory([affectedFile]);
    clearResponseReferencesForScope(scope);
    resetPiSessionForScope(scope);
    try { onHistoryDeleted?.(); } catch { /* 媒体取消异常不能撤销已经完成的历史删除。 */ }
    console.log(`[Chat] 清空历史 scope=${scope.mode} target=${scope.target || '-'} sessionId=${scope.sessionId || '-'}`);
    return getHistory();
}

function deleteConversationRound(options = {}) {
    const messageId = String(options.messageId || '');
    if (!messageId) return { success: false, history: getHistory(), message: '缺少消息 ID' };

    const matchesScope = (message) => {
        if (message.profileName && message.profileName !== activeProfile) return false;
        if (options.mode && (message.mode || 'group') !== options.mode) return false;
        if (Object.prototype.hasOwnProperty.call(options, 'target') && (message.target || null) !== (options.target || null)) return false;
        if (Object.prototype.hasOwnProperty.call(options, 'sessionId')) {
            return (message.sessionId || 'default') === (options.sessionId || 'default');
        }
        return true;
    };

    for (const [key, messages] of Object.entries(chatHistories)) {
        const removal = getConversationRoundRemoval(messages, messageId, matchesScope);
        if (!removal) continue;
        if (!removal.isUserMessage) return { success: false, history: getHistory(), message: '只能删除用户消息所在的对话轮次' };

        historyStore.ensurePreviousDayBackup();
        const removedIds=new Set(messages.slice(removal.index,removal.index+removal.removeCount).map(message=>message.id));
        const retained=messages.filter(message=>!removedIds.has(message.id)&&message.replyToMessageId!==removal.message.id);
        chatHistories[key]=retained;
        if (retained.length === 0) delete chatHistories[key];
        saveHistory([historyStore.getHistoryFileName(removal.message)]);
        resetPiSessionForMessage(removal.message);
        try { onHistoryDeleted?.(); } catch { /* 不因取消钩子异常恢复已删除的记录。 */ }
        return { success: true, history: getHistory() };
    }

    return { success: false, history: getHistory(), message: '对话轮次不存在' };
}

function getConversationRoundRemoval(messages, messageId, matchesScope = () => true) {
    const index = messages.findIndex(message => String(message.id || '') === String(messageId) && matchesScope(message));
    if (index < 0) return null;

    const message = messages[index];
    const isLegacyRound = message.user !== undefined || message.assistant !== undefined;
    const isUserMessage = isLegacyRound || message.role === 'user' || message.role === 'control';
    const removeCount = isLegacyRound || messages[index + 1]?.role !== 'assistant' ? 1 : 2;
    return { index, removeCount, message, isUserMessage };
}

function buildPiConversationKey(mode, target, sessionId) {
    return JSON.stringify({
        mode: mode || 'group',
        target: target || null,
        sessionId: sessionId || 'default'
    });
}

function resetPiSessionForMessage(message) {
    const profile = getProfileByName(message.profileName || activeProfile);
    if (!profile || profile.mode !== 'agent') return;
    const template = normalizeChatTemplate(getTemplateByName(message.templateId) || {
        id: 'default',
        name: 'default',
        content: '',
        permissionProfile: 'readonly'
    });
    const runtimeManager = profile.backend === 'codex' ? codexRuntimeManager : piRuntimeManager;
    if (!runtimeManager?.resetSession) return;
    runtimeManager.resetSession(
        profile,
        template,
        buildPiConversationKey(message.mode, message.target, message.sessionId)
    );
}

function resetPiSessionForScope(options = {}) {
    resetPiSessionForMessage({
        profileName: activeProfile,
        templateId: options.mode === 'private' ? options.target : 'default',
        mode: options.mode || 'group',
        target: options.target || null,
        sessionId: options.sessionId || 'default'
    });
}

function getSession() {
    return { ...chatSession };
}

/**
 * 记录聊天模式的实际变化。
 * 来源和显示端 ID 只作为诊断元数据使用，不写入持久化会话，避免改变旧协议。
 */
function logModeChange(previousSession, nextSession, metadata = {}) {
    const previousMode = previousSession.mode || 'group';
    const nextMode = nextSession.mode || 'group';
    const previousTarget = previousSession.privateTarget || '-';
    const nextTarget = nextSession.privateTarget || '-';
    if (previousMode === nextMode && previousTarget === nextTarget) return false;

    const source = String(metadata.source || 'unknown').trim() || 'unknown';
    const displayId = String(metadata.displayId || '').trim();
    const displaySummary = displayId ? ` displayId=${displayId}` : '';
    console.log(
        `[Chat] 模式切换 ${previousMode} -> ${nextMode} `
        + `previousTarget=${previousTarget} target=${nextTarget} `
        + `source=${source}${displaySummary}`
    );
    return true;
}

function shouldPersistSession(metadata = {}) {
    return metadata.persist !== false;
}

function setSession(session, metadata = {}) {
    const previousSession = getSession();
    if (session.mode !== undefined) chatSession.mode = session.mode;
    if (session.privateTarget !== undefined) chatSession.privateTarget = session.privateTarget;
    // 工作角色与私聊助手共用既有会话存储，重开后由权威快照恢复当前角色。
    if (session.roleTarget !== undefined) {
        chatSession.roleTarget = typeof session.roleTarget === 'string'
            ? session.roleTarget.trim() || null
            : null;
    }
    if (session.privateSessionId !== undefined) chatSession.privateSessionId = session.privateSessionId;
    if (session.playOnControl !== undefined) chatSession.playOnControl = session.playOnControl;
    if (session.commandMode !== undefined) chatSession.commandMode = session.commandMode;
    if (session.sessions !== undefined) {
        const incomingSessions = session.sessions && typeof session.sessions === 'object'
            ? session.sessions
            : {};
        const mergedSessions = { ...chatSession.sessions };
        for (const [target, entries] of Object.entries(incomingSessions)) {
            mergedSessions[target] = mergeSessionEntries(mergedSessions[target], entries);
        }
        chatSession.sessions = mergedSessions;
    }
    if (!chatSession.sessions) chatSession.sessions = {};
    logModeChange(previousSession, chatSession, metadata);
    if (shouldPersistSession(metadata)) saveSession();
    return getSession();
}

function setMode(mode, target = null, metadata = {}) {
    const previousSession = getSession();
    const nextSessionId = 'default';
    const modeChanged = previousSession.mode !== mode
        || previousSession.privateTarget !== target
        || (previousSession.mode === 'private' && previousSession.privateSessionId !== nextSessionId);
    if (modeChanged) {
        resetPiSessionForScope({
            mode: previousSession.mode,
            target: previousSession.mode === 'private' ? previousSession.privateTarget : null,
            sessionId: previousSession.privateSessionId || 'default'
        });
    }
    chatSession.mode = mode;
    chatSession.privateTarget = target;
    chatSession.privateSessionId = nextSessionId;
    logModeChange(previousSession, chatSession, metadata);
    if (shouldPersistSession(metadata)) saveSession();
    return getSession();
}

function getCommands() {
    return { ...chatCommands };
}

function setCommands(commands) {
    if (commands && typeof commands === 'object') {
        if (commands.commands) {
            chatCommands = { commands: { ...commands.commands } };
        } else {
            chatCommands = { commands: { ...commands } };
        }
    }
    saveCommands();
    return getCommands();
}

function addCommand(keyword, actions) {
    chatCommands.commands[keyword] = actions;
    saveCommands();
    return getCommands();
}

function removeCommand(keyword) {
    delete chatCommands.commands[keyword];
    saveCommands();
    return getCommands();
}

function getImportantRecords() {
    return [...importantRecords];
}

function addImportantRecord(content, role, name) {
    const record = {
        id: Date.now().toString(),
        timestamp: Date.now(),
        role: role,
        name: name,
        content: content
    };
    importantRecords.unshift(record);
    saveImportantRecords();
    return record;
}

function addMessage(message) {
    const content = message.content ? message.content.substring(0, MAX_MESSAGE_LENGTH) : '';
    const reasoning = typeof message.reasoning === 'string'
        ? message.reasoning.substring(0, MAX_MESSAGE_LENGTH)
        : undefined;
    const speech = typeof message.speech === 'string'
        ? message.speech.substring(0, MAX_MESSAGE_LENGTH)
        : undefined;
    // 游戏协议只供聊天界面展示；与正文分开保存，避免进入后续模型上下文和朗读。
    const gameTrace = Array.isArray(message.gameTrace)
        ? message.gameTrace.slice(0, 128).filter(item => item && typeof item.text === 'string')
            .map(item => ({ kind: ['User', 'AI', 'GameUser', 'GameAI', 'GM'].includes(item.kind) ? item.kind : 'GM',
                text: item.text.slice(0, 512), summary: typeof item.summary === 'string'
                    ? item.summary.slice(0, 160) : '',
                sequence: Number.isSafeInteger(item.sequence) ? item.sequence : 0 }))
        : [];
    const msg = {
        id: Date.now().toString() + Math.random().toString(36).substring(2, 6),
        timestamp: Date.now(),
        role: message.role || 'user',
        name: message.name || '',
        ip: message.ip || '',
        content: content,
        ...(reasoning ? { reasoning } : {}),
        ...(speech ? { speech } : {}),
        ...(Number.isFinite(message.reasoningMs) ? { reasoningMs: message.reasoningMs } : {}),
        ...(message.inferenceMetrics?.final ? { inferenceMetrics: message.inferenceMetrics } : {}),
        ...(gameTrace.length ? { gameTrace } : {}),
        ...(Array.isArray(message.images) ? { images: message.images.map(image => ({ ...image })) } : {}),
        ...(Array.isArray(message.attachments) ? { attachments: message.attachments.map(item => ({ ...item })) } : {}),
        ...(message.imageGeneration ? { imageGeneration: { ...message.imageGeneration } } : {}),
        ...(Array.isArray(message.videos)?{videos:message.videos.map(video=>({...video}))}:{}),
        ...(message.videoGeneration?{videoGeneration:{...message.videoGeneration}}:{}),
        // 保存本轮用户消息引用，历史语音播放不会误取其他并发回复的提问。
        ...(typeof message.replyToMessageId === 'string'
            ? { replyToMessageId: message.replyToMessageId.slice(0, 128) } : {}),
        mode: message.mode || chatSession.mode,
        target: message.target || chatSession.privateTarget,
        sessionId: message.sessionId || chatSession.privateSessionId || 'default',
        profileName: message.profileName || activeProfile,
        templateId: message.templateId || 'default'
    };

    const key = sessionKey(
        msg.mode,
        msg.target,
        msg.sessionId,
        msg.profileName,
        msg.templateId
    );
    if (!chatHistories[key]) chatHistories[key] = [];
    chatHistories[key].push(msg);
    trimHistory();
    saveHistory([historyStore.getHistoryFileName(msg)]);
    if (msg.imageGeneration || msg.images?.length || msg.videoGeneration || msg.videos?.length || msg.attachments?.length) flushHistorySave();
    
    if (content && content.startsWith('系统记录')) {
        const importantContent = content.replace('系统记录', '').trim();
        if (importantContent) {
            addImportantRecord(importantContent, msg.role, msg.name);
        }
    }
    
    return msg;
}

/** 按消息ID更新原会话，生成结果不依赖当前选中聊天；已删除的消息不复活。 */
function updateMessage(id, patch) {
    const message = getAllHistoryMessages().find(item => item.id === id);
    if (!message) return null;
    for (const key of ['content', 'images', 'imageGeneration', 'videos', 'videoGeneration']) {
        if (Object.hasOwn(patch, key)) message[key] = patch[key];
    }
    for (const key of ['reasoning', 'speech']) {
        if (typeof patch[key] === 'string') message[key] = patch[key].substring(0, MAX_MESSAGE_LENGTH);
    }
    if (Number.isFinite(patch.reasoningMs)) message.reasoningMs = patch.reasoningMs;
    if (patch.inferenceMetrics?.final) message.inferenceMetrics = patch.inferenceMetrics;
    if (Array.isArray(patch.gameTrace)) message.gameTrace = patch.gameTrace.slice(0, 128);
    saveHistory([historyStore.getHistoryFileName(message)]);
    flushHistorySave();
    return message;
}

function estimateTokens(text) {
    if (!text) return 0;
    // 粗略估算: 中文约 1-2 char/token, 英文约 4 char/token, 中英文混合保守取 / 2
    return Math.ceil(text.length / 2);
}

function tokenCount(item) {
    if (item.content) return estimateTokens(item.content) + 10;
    if (item.user && item.assistant) return estimateTokens(item.user) + estimateTokens(item.assistant) + 20;
    return 0;
}

function trimHistoryToBudget(recentHistory, budget) {
    if (!recentHistory.length || budget <= 0) return [];
    let total = recentHistory.reduce((s, it) => s + tokenCount(it), 0);
    if (total <= budget) return recentHistory;
    const trimmed = [...recentHistory];
    while (trimmed.length > 0 && total > budget) {
        total -= tokenCount(trimmed.shift());
    }
    return trimmed;
}

function findTemplate(templateId) {
    if (!templateId) return null;
    return chatTemplates.find(template => (
        template.id === templateId || template.name === templateId
    )) || null;
}

function getHistoryForOptions(options = {}) {
    const profileName = options.profileName || activeProfile;
    const templateId = options.templateId || 'default';
    const key = sessionKey(
        options.mode,
        options.target,
        options.sessionId || chatSession.privateSessionId,
        profileName,
        templateId
    );
    return chatHistories[key] || [];
}

function buildImageMessageContent(text, images, profile = getActiveProfileConfig(), videos = []) {
    if ((!Array.isArray(images) || images.length === 0) && !videos.length) return text;
    const responseProtocol = normalizeChatTransport(profile).protocol === 'openai-responses';
    const content = [{
        type: responseProtocol ? 'input_text' : 'text',
        text: String(text || '')
    }];
    for (const image of images) {
        if (image.id) content.push({ type: responseProtocol ? 'input_text' : 'text', text: `图片ID：${image.id}` });
        if (responseProtocol) {
            content.push({ type: 'input_image', image_url: image.dataUrl });
        } else {
            content.push({ type: 'image_url', image_url: { url: image.dataUrl } });
        }
    }
    for (const video of videos) content.push(responseProtocol ? { type: 'input_video', file_id: video.fileId }
        : { type: 'video_url', video_url: { file_id: video.fileId } });
    return content;
}

/** 会话复用只准备新增附件；确需重建时重新读取本地图，不能用增量附件列表冒充完整恢复。 */
async function prepareChatRequest(userMessage, options, profile) {
    const responseSessionKey = getResponsesSessionKey(options);
    const fingerprint = getResponsesFingerprint(options, profile);
    const state = responsesSessionStates[responseSessionKey];
    const reusable = normalizeChatTransport(profile).protocol === 'openai-responses' && state
        && equivalentResponsesFingerprint(state.fingerprint, fingerprint)
        && Boolean(state.latestResponseId || state.conversationId);
    const mediaOptions = { current: options.images || [], history: options.contextImages || [],
        allowed: profile.supportsImageUpload !== false, sameUpstream: reusable,
        knownIds: state?.sentImageIds || [], profileName: profile.name || activeProfile,
        readImage: options.readChatImage || readChatImage, signal: options.signal };
    const media = await prepareMediaImages(mediaOptions);
    const history = options.includeHistory && options.contextCount > 0
        ? (Array.isArray(options.historyMessages) ? options.historyMessages : getHistoryForOptions({ ...options, profileName: profile.name || activeProfile,
            templateId: options.templateTarget || options.useTemplate || 'default' })).slice(-options.contextCount) : [];
    const fileOptions = { current: options.attachments || [], history, read: options.readChatAttachment || readChatAttachment,
        upload: (file, args) => options.tierOverride?.client
            ? options.tierOverride.client.uploadFile ? options.tierOverride.client.uploadFile(file, args) : Promise.reject(new Error('当前Chat2API实例尚未接入视频文件上传'))
            : getResponsesClient(profile).uploadFile(file, args),
        videoAllowed: profile.supportsVideoUpload === true, sameUpstream: reusable, knownIds: media.sentImageIds,
        signal: options.signal, textBudget: chatConfig.maxTokens || 4096, userText: userMessage, systemText: options.systemPrompt || chatConfig.systemPrompt || '' };
    let files = await prepareChatAttachments(fileOptions);
    media.sentImageIds = files.sentIds;
    const make = () => ({
        messages: buildMessages(files.currentText, { ...options, historyMessages: files.history, profileName: profile.name || activeProfile, images: media.images, videos: files.videos }),
        currentInput: [{ role: 'user', content: buildImageMessageContent(
            [options.turnContext, files.currentText].filter(Boolean).join('\n'), media.images, profile, files.videos) }],
    });
    return { ...make(), responseSessionKey, sessionKey: responseSessionKey, fingerprint, state, media,
        rebuildMessages: async () => {
            Object.assign(media, await prepareMediaImages({ ...mediaOptions, sameUpstream: false, knownIds: [] }));
            files = await prepareChatAttachments({ ...fileOptions, sameUpstream: false, knownIds: media.sentImageIds });
            media.sentImageIds = files.sentIds;
            return make();
        } };
}

function buildMessages(userMessage, options = {}) {
    const {
        useTemplate = null,
        templateTarget = null,
        systemPrompt = null,
        includeHistory = false,
        contextCount = 0,
        mode = null,
        target = null,
        sessionId = null,
        historyMessages = null,
        profileName = activeProfile,
        promptFormat = chatConfig.promptFormat,
        images = [], videos = []
    } = options;
    const profile = llmProfiles.find((item) => item.name === profileName) || getActiveProfileConfig();
    const templateId = templateTarget || useTemplate || 'default';
    const format = promptFormat || 'openai';
    const sysPrompt = systemPrompt || chatConfig.systemPrompt;
    const selectedTemplate = findTemplate(templateId);
    // 游戏桥会把角色设定接在协议提示末尾；完整末尾块已在 System 中时不再作为 User 重复发送。
    const templateAlreadyInSystem = selectedTemplate && (sysPrompt === selectedTemplate.content
        || sysPrompt.endsWith(`\n\n${selectedTemplate.content}`));
    const template = selectedTemplate && !templateAlreadyInSystem ? selectedTemplate : null;
    const inputBudget = chatConfig.maxTokens || 4096;
    const sessionHistory = Array.isArray(historyMessages)
        ? historyMessages
        : getHistoryForOptions({
            mode,
            target,
            sessionId,
            profileName,
            templateId
        });
    let recentHistory = sessionHistory.slice(-contextCount);

    // 统计与实际请求共用本次筛选结果，不从界面气泡数量推测。这里只估算文本token。
    const reportUsage = (inputTokens) => {
        const usage = { estimated: true, inputTokens, budgetTokens: inputBudget,
            percent: Math.round(inputTokens * 100 / inputBudget),
            historyCount: recentHistory.filter(item => item.content || (item.user && item.assistant)).length,
            historyLimit: includeHistory ? Math.max(0, Number(contextCount) || 0) : 0,
            imageCount: images.length };
        try { options.onContextUsage?.(usage); }
        catch (error) { console.warn(`[Chat] 上下文统计回传失败: ${error.message}`); }
    };

    if (recentHistory.length > 0) {
        const last = recentHistory[recentHistory.length - 1];
        if (last.role === 'user' || last.role === 'control') {
            recentHistory = recentHistory.slice(0, -1);
        }
    }

    if (format === 'raw') {
        const fixedText = `System:${sysPrompt}\n${template ? `User:${template.content}\n` : ''}User:${userMessage}`;
        const historyBudget = inputBudget - estimateTokens(fixedText);
        recentHistory = includeHistory && contextCount > 0 && historyBudget > 0
            ? trimHistoryToBudget(recentHistory, historyBudget)
            : [];
        let raw = `System:${sysPrompt}\n`;
        for (const item of recentHistory) {
            if (item.content) raw += `${item.role === 'assistant' ? 'AI' : 'User'}:${item.content}\n`;
            if (item.user && item.assistant) raw += `User:${item.user}\nAI:${item.assistant}\n`;
        }
        if (template) raw += `User:${template.content}\n`;
        raw += `User:${userMessage}`;
        reportUsage(estimateTokens(raw));
        return [{ role: 'user', content: buildImageMessageContent(raw, images, profile, videos) }];
    }

    const messages = [{ role: 'system', content: sysPrompt }];
    let fixedTokens = tokenCount({ content: sysPrompt }) + 20;
    if (template) fixedTokens += tokenCount({ content: template.content }) + 10;
    fixedTokens += tokenCount({ content: userMessage }) + 10;
    const historyBudget = inputBudget - fixedTokens;
    if (!includeHistory || contextCount <= 0 || historyBudget <= 0) recentHistory = [];
    if (includeHistory && contextCount > 0 && historyBudget > 0) {
        recentHistory = trimHistoryToBudget(recentHistory, historyBudget);
        for (const item of recentHistory) {
            if (item.content) {
                messages.push({
                    role: item.role === 'assistant' ? 'assistant' : 'user',
                    content: item.content
                });
            }
            if (item.user && item.assistant) {
                messages.push({ role: 'user', content: item.user });
                messages.push({ role: 'assistant', content: item.assistant });
            }
        }
    }
    if (template) messages.push({ role: 'user', content: template.content });
    messages.push({ role: 'user', content: buildImageMessageContent(userMessage, images, profile, videos) });
    reportUsage(fixedTokens + recentHistory.reduce((total, item) => total + tokenCount(item), 0));
    return messages;
}

/** 查询只组装消息并读取相同统计，不发送网络请求或写入历史。 */
function getContextUsage(userMessage = '', options = {}) {
    let usage = null;
    buildMessages(userMessage, { ...options, onContextUsage: value => { usage = value; } });
    return usage;
}

// 在 pendingText 中从右向左扫描最后一个完整句子边界
// 中文句号/问号/感叹号直接分句，英文句点需后跟空白/换行（避免缩写和数字）
function findLastSentenceBoundary(text) {
    if (!text) return -1;
    const cnEnd = new Set(['。', '！', '？', '～']);
    const enEnd = new Set(['.', '!', '?', '~']);
    for (let i = text.length - 2; i >= 0; i--) {
        if (cnEnd.has(text[i])) return i + 1;
        if (enEnd.has(text[i]) && (text[i + 1] === '\n' || text[i + 1] === ' ')) {
            return i + 1;
        }
    }
    return -1;
}

/**
 * 统一拆分聊天流：控制端接收最终回答和独立 reasoning，TTS 接收按原顺序去标签的 speech。
 * Responses、Chat Completions、Pi/Codex Agent 复用同一解析器，避免不同协议的展示和播报边界不一致。
 */
function createChatStreamOutput(callbacks = {}) {
    const { onChunk, onSentence } = callbacks;
    const filter = createThinkOutputFilter();
    let fullMessage = '';
    let fullReasoning = '';
    let fullSpeech = '';
    let structuredReasoning = '';
    let filteredReasoning = '';
    let filteredSpeech = '';
    let pendingSpeech = { stream: createMarkdownSentenceStream(), phase: 'answer' };

    const emitSegments = segments => {
        for (const segment of segments) {
            onSentence?.(segment.text, fullMessage, fullReasoning, fullSpeech,
                pendingSpeech.phase, segment.subtitle);
        }
    };
    const emitPendingSentence = () => emitSegments(pendingSpeech.stream.finish());
    const appendSpeechSegments = segments => {
        for (const segment of segments) {
            const text = typeof segment?.text === 'string' ? segment.text : '';
            if (!text) continue;
            const phase = segment.phase === 'think' ? 'think' : 'answer';
            if (pendingSpeech.phase !== phase) {
                emitPendingSentence();
                pendingSpeech = { stream: createMarkdownSentenceStream(), phase };
            }
            // 完整句在本块就入队，不再等待下一个分句；Markdown状态保留到本阶段结束。
            emitSegments(pendingSpeech.stream.push(text));
        }
    };

    const publish = (result) => {
        const previousMessage = fullMessage;
        const previousReasoning = fullReasoning;
        fullMessage = result.message;
        filteredReasoning = result.reasoning;
        filteredSpeech = result.speech;
        fullReasoning = structuredReasoning + filteredReasoning;
        fullSpeech = structuredReasoning + filteredSpeech;
        // 孤立结束标签可能回收暂存前缀；answer 或 reasoning 改变时都通知界面重绘。
        if (fullMessage !== previousMessage || fullReasoning !== previousReasoning) {
            onChunk?.(
                result.delta,
                fullMessage,
                fullReasoning,
                result.reasoningDelta,
                result.speechDelta,
                fullSpeech
            );
        }
        if (!result.speechDelta) return;
        appendSpeechSegments(result.speechSegments || [{
            text: result.speechDelta,
            phase: result.reasoningDelta && !result.delta ? 'think' : 'answer'
        }]);
    };

    return {
        pushReasoning(chunk) {
            if (typeof chunk !== 'string' || !chunk) return;
            structuredReasoning += chunk;
            fullReasoning = structuredReasoning + filteredReasoning;
            fullSpeech = structuredReasoning + filteredSpeech;
            onChunk?.('', fullMessage, fullReasoning, chunk, chunk, fullSpeech);
            appendSpeechSegments([{ text: chunk, phase: 'think' }]);
        },
        push(chunk) {
            publish(filter.push(chunk));
            if (filter.justClosed()) callbacks.onReasoningEnd?.();
        },
        finish(finalText = null) {
            publish(filter.finish(finalText));
            emitPendingSentence();
        },
        getMessage() {
            return fullMessage;
        },
        getReasoning() {
            return fullReasoning;
        },
        getSpeech() {
            return fullSpeech;
        },
        getPendingText() {
            return pendingSpeech.stream.getPending();
        },
        getPendingSpeechSegments() {
            // finish已原子冲刷尾段；旧调用方仍可查询，不能再次投递同一段。
            return [];
        }
    };
}

async function chat(userMessage, options = {}) {
    const activeProfileConfig = llmProfiles.find(profile => profile.name === activeProfile);
    if (activeProfileConfig?.mode === 'agent') {
        return chatStream(userMessage, options, {});
    }
    const { useTemplate = null, displayId = null, systemPrompt = null, includeHistory = false, contextCount = 0, mode = null, target = null, templateTarget = null, sessionId = null, historyMessages = null, images = [] } = options;

    try {
        const baseProfile = activeProfileConfig || getActiveProfileConfig();
        const tierOverride = options.tierOverride;
        const profile = tierOverride ? { ...baseProfile, model: tierOverride.model,
            protocol: 'openai-responses', apiUrl: `http://aasc-chat2api/${tierOverride.providerId}` } : baseProfile;
        const transport = normalizeChatTransport(profile);
        const requestContext = await prepareChatRequest(userMessage, options, profile);
        const messages = requestContext.messages;
        let assistantMessage = '';
        let assistantReasoning = '';
        let assistantSpeech = '';
        let assistantImages = []; let assistantVideos = []; let videoGeneration;
        if (transport.protocol === 'openai-responses') {
            const { responseSessionKey, fingerprint } = requestContext;
            const response = await requestResponsesWithRecovery({
                ...requestContext,
                messages,
                userMessage,
                state: responsesSessionStates[responseSessionKey],
                sessionKey: responseSessionKey,
                fingerprint,
                profile,
                client: tierOverride?.client,
                model: profile.model || chatConfig.model,
                maxTokens: profile.maxTokens || chatConfig.maxTokens,
                temperature: profile.temperature ?? chatConfig.temperature,
                stream: false,
                signal: options.signal
            });
            const parsedOutput = parseThinkOutput(extractResponsesText(response));
            assistantMessage = parsedOutput.answer;
            assistantReasoning = (typeof response?.reasoning_text === 'string' ? response.reasoning_text : '') + parsedOutput.reasoning;
            assistantSpeech = (typeof response?.reasoning_text === 'string' ? response.reasoning_text : '') + parsedOutput.speech;
            assistantImages = extractOutputImages(response);
            assistantVideos=extractOutputVideos(response);videoGeneration=response.video_generation;
            saveResponseReference(responseSessionKey, response, fingerprint, requestContext.media.sentImageIds);
        } else {
            const requestBody = {
                model: profile.model || chatConfig.model,
                messages: messages,
                max_tokens: profile.maxTokens || chatConfig.maxTokens,
                temperature: profile.temperature ?? chatConfig.temperature
            };
            const headers = { 'Content-Type': 'application/json' };
            if (profile.apiKey) headers.Authorization = 'Bearer ' + profile.apiKey;
            const response = await makeRequest(transport.requestUrl || profile.apiUrl || chatConfig.apiUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(requestBody),
                requestOptions: transport.requestOptions
            });
            const data = JSON.parse(response);
            if (!data.choices?.[0]?.message) throw new Error('Invalid response format from API');
            const parsedOutput = parseThinkOutput(extractOutputText(data.choices[0].message));
            assistantMessage = parsedOutput.answer;
            assistantReasoning = parsedOutput.reasoning;
            assistantSpeech = parsedOutput.speech;
            assistantImages = extractOutputImages(data.choices[0].message);
            assistantVideos=extractOutputVideos(data.choices[0].message);videoGeneration=data.choices[0].message.video_generation;
        }

        const templateId = templateTarget || useTemplate || 'default';
        const historyKey = sessionKey(mode, target, sessionId || chatSession.privateSessionId, activeProfile, templateId);
        if (!chatHistories[historyKey]) chatHistories[historyKey] = [];
        chatHistories[historyKey].push({
            id: Date.now().toString(),
            user: userMessage.substring(0, MAX_MESSAGE_LENGTH),
            assistant: assistantMessage.substring(0, MAX_MESSAGE_LENGTH),
            reasoning: assistantReasoning.substring(0, MAX_MESSAGE_LENGTH),
            speech: assistantSpeech.substring(0, MAX_MESSAGE_LENGTH),
            timestamp: Date.now(),
            displayId: displayId,
            mode: mode || chatSession.mode,
            target: target || chatSession.privateTarget,
            sessionId: sessionId || chatSession.privateSessionId || 'default',
            profileName: activeProfile,
            templateId
        });
        trimHistory();
        saveHistory([historyStore.getHistoryFileName({ mode, target })]);
        return {
            success: true,
            message: assistantMessage,
            reasoning: assistantReasoning,
            speech: assistantSpeech,
            ...(assistantImages.length ? { images: assistantImages } : {}),
            ...(assistantVideos.length?{videos:assistantVideos}:{}),...(videoGeneration?{videoGeneration}:{}),
            history: getHistory()
        };
    } catch (error) {
        console.error('[Chat] API调用失败:', error.message);
        return {
            success: false,
            error: error.message,
            history: getHistory()
        };
    }
}

function buildAgentPrompt(messages) {
    return messages.map((message) => {
        const roleName = message.role === 'system'
            ? 'System:'
            : message.role === 'assistant' ? 'Assistant:' : 'User:';
        return `${roleName}\n${message.content}`;
    }).join('\n\n');
}

function buildCodexDeveloperInstructions(messages) {
    return messages
        .filter(message => message.role === 'system')
        .map(message => String(message.content || ''))
        .filter(Boolean)
        .join('\n\n');
}

function buildCodexConversationPrompt(messages) {
    return messages
        .filter(message => message.role !== 'system')
        .map((message) => {
            const roleName = message.role === 'assistant' ? 'Assistant:' : 'User:';
            return `${roleName}\n${message.content}`;
        })
        .join('\n\n');
}

async function chatStreamWithAgent(userMessage, options, callbacks, profile) {
    const {
        useTemplate = null,
        templateTarget = null,
        systemPrompt = null,
        includeHistory = false,
        contextCount = 0,
        mode = null,
        target = null,
        sessionId = null,
        historyMessages = null,
        conversationKey = null,
        ephemeral = false
    } = options;
    const { onChunk, onSentence, onComplete, onError } = callbacks;
    const template = normalizeChatTemplate(
        getTemplateByName(templateTarget || useTemplate) || {
            id: 'default',
            name: 'default',
            content: '',
            permissionProfile: 'readonly'
        }
    );
    const output = createChatStreamOutput({ onChunk, onSentence });
    let reportedError = false;

    try {
        if (options.images?.length) throw new Error('当前 Agent 入口尚未接入图片附件，请切换直接 LLM 配置');
        const runtimeManager = profile.backend === 'codex' ? codexRuntimeManager : piRuntimeManager;
        if (!runtimeManager) throw new Error(`${profile.backend} Runtime 未初始化`);
        const messages = buildMessages(userMessage, {
            useTemplate,
            templateTarget,
            systemPrompt,
            includeHistory,
            contextCount,
            mode,
            target,
            sessionId,
            historyMessages,
            profileName: profile.name,
            promptFormat: 'openai',
            onContextUsage: options.onContextUsage
        });
        const prompt = profile.backend === 'codex'
            ? buildCodexConversationPrompt(messages)
            : buildAgentPrompt(messages);
        const result = await runtimeManager.chatStream(profile, template, prompt, {
            onChunk: (chunk) => {
                output.push(chunk);
            },
            onComplete: (message) => {
                output.finish(typeof message === 'string' ? message : null);
                const fullMessage = output.getMessage();
                const fullReasoning = output.getReasoning();
                const fullSpeech = output.getSpeech();
                for (const pending of output.getPendingSpeechSegments()) {
                    onSentence?.(pending.text, fullMessage, fullReasoning, fullSpeech, pending.phase);
                }
                onComplete?.(fullMessage, getHistory(), fullReasoning, fullSpeech);
            },
            onError: (error) => {
                reportedError = true;
                onError?.(error);
            }
        }, {
            developerInstructions: profile.backend === 'codex'
                ? buildCodexDeveloperInstructions(messages)
                : undefined,
            continuationPrompt: userMessage,
            conversationKey: conversationKey || buildPiConversationKey(mode, target, sessionId),
            ephemeral
        });
        output.finish(typeof result.message === 'string' ? result.message : null);
        const fullMessage = output.getMessage();
        const fullReasoning = output.getReasoning();
        const fullSpeech = output.getSpeech();
        return {
            success: true,
            message: fullMessage,
            reasoning: fullReasoning,
            speech: fullSpeech,
            history: getHistory()
        };
    } catch (error) {
        console.error(`[Chat] ${profile.backend} Agent调用失败:`, error.message);
        if (!reportedError) onError?.(error.message);
        return {
            success: false,
            error: error.message,
            history: getHistory()
        };
    }
}

async function chatStream(userMessage, options = {}, callbacks = {}) {
    const { useTemplate = null, displayId = null, systemPrompt = null, includeHistory = false, contextCount = 0, mode = null, target = null, templateTarget = null, sessionId = null, historyMessages = null, images = [] } = options;
    const { onChunk, onSentence, onComplete, onError } = callbacks;
    const outputImages = createOutputImageCollector(callbacks.onImages);
    const outputVideos = createOutputVideoCollector(callbacks.onVideos);

    const activeProfileConfig = llmProfiles.find(profile => profile.name === activeProfile);
    if (activeProfileConfig?.mode === 'agent') {
        return chatStreamWithAgent(userMessage, {
            ...options,
            useTemplate,
            templateTarget,
            systemPrompt,
            includeHistory,
            contextCount,
            mode,
            target,
            sessionId,
            historyMessages
        }, callbacks, activeProfileConfig);
    }

    const baseProfile = activeProfileConfig || getActiveProfileConfig();
    const tierOverride = options.tierOverride;
    const profile = tierOverride ? { ...baseProfile, model: tierOverride.model,
        protocol: 'openai-responses', apiUrl: `http://aasc-chat2api/${tierOverride.providerId}` } : baseProfile;
    const transport = normalizeChatTransport(profile);
    if (transport.protocol === 'openai-responses') {
        const output = createChatStreamOutput({ onChunk, onSentence, onReasoningEnd: options.onReasoningEnd });
        try {
            const requestContext = await prepareChatRequest(userMessage, options, profile);
            const messages = requestContext.messages;
            const { responseSessionKey, fingerprint } = requestContext;
            let streamedText = '';
            let completedResponse;
            const meter = options.onInferenceMetrics ? createInferenceMeter() : null;
            const doneParts = new Map();
            await streamResponsesWithRecovery({
                ...requestContext,
                messages,
                userMessage,
                state: responsesSessionStates[responseSessionKey],
                sessionKey: responseSessionKey,
                fingerprint,
                profile,
                client: tierOverride?.client,
                model: profile.model || chatConfig.model,
                maxTokens: profile.maxTokens || chatConfig.maxTokens,
                temperature: profile.temperature ?? chatConfig.temperature,
                stream: true,
                signal: options.signal
            }, (event) => {
                if (event?.type === 'response.progress' && !options.signal?.aborted) {
                    const status = normalizeChatProgress(event);
                    if (status) {
                        try { callbacks.onStatus?.(status); } catch { /* 临时提示的接收异常不能中断聊天或触发生图/消息补发。 */ }
                    }
                }
                if (event?.type === 'response.reasoning_text.done') options.onReasoningEnd?.();
                outputImages.pushEvent(event);
                outputVideos.pushEvent(event);
                if (event?.type === 'response.reasoning_text.delta' && typeof event.delta === 'string') {
                    output.pushReasoning(event.delta);
                }
                if (event?.type === 'response.output_text.delta' && typeof event.delta === 'string') {
                    const sample = meter?.push(event.delta);
                    if (sample) options.onInferenceMetrics(sample);
                    streamedText += event.delta;
                    output.push(event.delta);
                }
                if (event?.type === 'response.output_text.done' && typeof event.text === 'string') {
                    doneParts.set(`${event.output_index ?? 0}:${event.content_index ?? 0}`, event.text);
                }
                if (event?.type === 'response.completed') completedResponse = event.response;
            });
            // 终帧可能补齐最后几字或包含唯一的正文。仅追加确认未输出的后缀，不重复显示或朗读。
            const finalText = extractResponsesText(completedResponse) || [...doneParts.values()].join('');
            if (finalText.length > streamedText.length && finalText.startsWith(streamedText)) {
                output.push(finalText.slice(streamedText.length));
            }
            output.finish();
            const fullMessage = output.getMessage();
            if (!fullMessage.trim() && !outputImages.getImages().length && !outputVideos.getVideos().length
                && !outputVideos.getGeneration().status) {
                throw new Error(tierOverride?.providerId === 'qwen' ? 'Qwen 网页未返回正文，请检查外部登录状态或切换模型' : '模型未返回有效正文或媒体');
            }
            if (meter) options.onInferenceMetrics(meter.finish(completedResponse));
            if (completedResponse) saveResponseReference(responseSessionKey, completedResponse, fingerprint, requestContext.media.sentImageIds);
            const fullReasoning = output.getReasoning();
            const fullSpeech = output.getSpeech();
            for (const pending of output.getPendingSpeechSegments()) {
                onSentence?.(pending.text, fullMessage, fullReasoning, fullSpeech, pending.phase);
            }
            onComplete?.(fullMessage, getHistory(), fullReasoning, fullSpeech);
            return {
                success: true,
                message: fullMessage,
                reasoning: fullReasoning,
                speech: fullSpeech,
                ...(outputImages.getImages().length ? { images: outputImages.getImages() } : {}),
                ...(outputVideos.getVideos().length?{videos:outputVideos.getVideos()}:{}),
                ...(outputVideos.getGeneration().status?{videoGeneration:outputVideos.getGeneration()}:{}),
                history: getHistory()
            };
        } catch (error) {
            console.error('[Chat] Responses 流式API调用失败:', error.message);
            onError?.(error.message);
            return { success: false, error: error.message, history: getHistory() };
        }
    }

    const output = createChatStreamOutput({ onChunk, onSentence, onReasoningEnd: options.onReasoningEnd });

    try {
        const messages = (await prepareChatRequest(userMessage, options, profile)).messages;
        
        const requestBody = {
            model: profile.model || chatConfig.model,
            messages: messages,
            max_tokens: profile.maxTokens || chatConfig.maxTokens,
            temperature: profile.temperature ?? chatConfig.temperature,
            stream: true
        };
        
        const streamHeaders = { 'Content-Type': 'application/json' };
        if (profile.apiKey) streamHeaders['Authorization'] = 'Bearer ' + profile.apiKey;
        await makeStreamRequest(transport.requestUrl || profile.apiUrl || chatConfig.apiUrl, {
            method: 'POST',
            headers: streamHeaders,
            body: JSON.stringify(requestBody),
            requestOptions: transport.requestOptions
        }, (line) => {
            if (line.startsWith('data: ')) {
                const data = line.slice(6);
                if (data === '[DONE]') {
                    return;
                }
                
                try {
                    const parsed = JSON.parse(data);
                    outputImages.pushMessage(parsed.choices?.[0]?.delta);
                    outputVideos.pushMessage(parsed.choices?.[0]?.delta);
                    const content = extractOutputText(parsed.choices?.[0]?.delta);
                    
                    if (content) {
                        output.push(content);
                    }
                } catch (e) {
                    // Ignore parse errors for individual chunks
                }
            }
        });
        output.finish();
        const fullMessage = output.getMessage();
        const fullReasoning = output.getReasoning();
        const fullSpeech = output.getSpeech();
        for (const pending of output.getPendingSpeechSegments()) {
            if (onSentence) {
                onSentence(pending.text, fullMessage, fullReasoning, fullSpeech, pending.phase);
            }
        }
        
        if (onComplete) {
            onComplete(fullMessage, getHistory(), fullReasoning, fullSpeech);
        }
        
        return {
            success: true,
            message: fullMessage,
            reasoning: fullReasoning,
            speech: fullSpeech,
            ...(outputImages.getImages().length ? { images: outputImages.getImages() } : {}),
                ...(outputVideos.getVideos().length?{videos:outputVideos.getVideos()}:{}),
                ...(outputVideos.getGeneration().status?{videoGeneration:outputVideos.getGeneration()}:{}),
            history: getHistory()
        };
    } catch (error) {
        console.error('[Chat] 流式API调用失败:', error.message);
        if (onError) {
            onError(error.message);
        }
        return {
            success: false,
            error: error.message,
            history: getHistory()
        };
    }
}

function makeRequest(url, options) {
    return new Promise((resolve, reject) => {
        const urlObj = new URL(url);
        const isHttps = urlObj.protocol === 'https:';
        const httpModule = isHttps ? https : http;
        
        const reqOptions = {
            ...(options.requestOptions || {}),
            hostname: urlObj.hostname,
            port: urlObj.port || (isHttps ? 443 : 80),
            path: urlObj.pathname + urlObj.search,
            method: options.method || 'GET',
            headers: options.headers || {}
        };
        
        const req = httpModule.request(reqOptions, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve(data);
                } else {
                    reject(new Error(`HTTP ${res.statusCode}: ${data}`));
                }
            });
        });
        
        req.on('error', reject);
        req.setTimeout(30000, () => {
            req.destroy();
            reject(new Error('Request timeout'));
        });
        
        if (options.body) {
            req.write(options.body);
        }
        req.end();
    });
}

async function shutdown() {
    flushHistorySave();
    if (piRuntimeManager?.stopAll) await piRuntimeManager.stopAll();
    if (codexRuntimeManager?.stopAll) await codexRuntimeManager.stopAll();
}

function makeStreamRequest(url, options, onLine) {
    return new Promise((resolve, reject) => {
        const urlObj = new URL(url);
        const isHttps = urlObj.protocol === 'https:';
        const httpModule = isHttps ? https : http;
        
        const reqOptions = {
            ...(options.requestOptions || {}),
            hostname: urlObj.hostname,
            port: urlObj.port || (isHttps ? 443 : 80),
            path: urlObj.pathname + urlObj.search,
            method: options.method || 'GET',
            headers: options.headers || {}
        };
        
        const req = httpModule.request(reqOptions, (res) => {
            let buffer = '';
            
            res.on('data', chunk => {
                buffer += chunk.toString();
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                
                lines.forEach(line => {
                    const trimmed = line.trim();
                    if (trimmed) {
                        onLine(trimmed);
                    }
                });
            });
            
            res.on('end', () => {
                if (buffer.trim()) {
                    onLine(buffer.trim());
                }
                resolve();
            });
        });
        
        req.on('error', reject);
        req.setTimeout(60000, () => {
            req.destroy();
            reject(new Error('Request timeout'));
        });
        
        if (options.body) {
            req.write(options.body);
        }
        req.end();
    });
}

function listSessions(target) {
    if (!chatSession.sessions) chatSession.sessions = {};
    const existing = chatSession.sessions[target] || [];
    const recovered = recoverSessionsFromHistory(target, existing);
    const changed = JSON.stringify(existing) !== JSON.stringify(recovered);
    chatSession.sessions[target] = recovered;
    if (changed) {
        saveSession();
    }
    return recovered;
}

function createSession(target, name) {
    if (!chatSession.sessions) chatSession.sessions = {};
    if (!chatSession.sessions[target]) {
        chatSession.sessions[target] = [
            { id: 'default', name: '默认会话', createdAt: Date.now() }
        ];
    }

    const sessionId = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
    const session = {
        id: sessionId,
        name: name || '新会话',
        createdAt: Date.now()
    };
    chatSession.sessions[target].push(session);
    saveSession();
    return session;
}

function deleteSession(target, sessionId) {
    if (sessionId === 'default') return false;

    if (!chatSession.sessions || !chatSession.sessions[target]) return false;

    historyStore.ensurePreviousDayBackup();
    chatSession.sessions[target] = chatSession.sessions[target].filter(s => s.id !== sessionId);

    // 删除该目标和会话下所有 profile/template 隔离分区的历史。
    for (const key of Object.keys(chatHistories)) {
        chatHistories[key] = chatHistories[key].filter(message => (
            !(message.mode === 'private' && message.target === target && message.sessionId === sessionId)
        ));
        if (chatHistories[key].length === 0) delete chatHistories[key];
    }
    saveHistory([historyStore.getHistoryFileName({ mode: 'private', target })]);

    // 如果当前会话被删除，切回 default
    if (chatSession.privateTarget === target && chatSession.privateSessionId === sessionId) {
        chatSession.privateSessionId = 'default';
    }

    saveSession();
    return true;
}

function switchSession(target, sessionId, metadata = {}) {
    if (!chatSession.sessions || !chatSession.sessions[target]) return false;
    const exists = chatSession.sessions[target].some(s => s.id === sessionId);
    if (!exists) return false;

    const isPrivateSessionChanged = chatSession.mode === 'private'
        && (chatSession.privateTarget !== target || chatSession.privateSessionId !== sessionId);
    if (isPrivateSessionChanged) {
        resetPiSessionForScope({
            mode: 'private',
            target: chatSession.privateTarget,
            sessionId: chatSession.privateSessionId || 'default'
        });
    }

    chatSession.privateTarget = target;
    chatSession.privateSessionId = sessionId;
    if (shouldPersistSession(metadata)) saveSession();
    return true;
}

function getSessionHistory(target, sessionId) {
    const requestedSessionId = sessionId || 'default';
    return Object.values(chatHistories)
        .flat()
        .filter(message => (
            message.profileName === activeProfile
            && message.mode === 'private'
            && message.target === target
            && message.sessionId === requestedSessionId
        ));
}

function exportHistory() {
    if (!flushHistorySave()) throw new Error('聊天历史保存失败');
    return historyStore.createExport(getAllHistoryMessages());
}

function rebuildChatHistories(messages) {
    chatHistories = {};
    for (const sourceMessage of messages) {
        const message = historyStore.normalizeChatMessage(sourceMessage, {
            profileName: activeProfile,
            templateId: 'default'
        });
        const key = sessionKey(
            message.mode,
            message.target,
            message.sessionId,
            message.profileName,
            message.templateId
        );
        if (!chatHistories[key]) chatHistories[key] = [];
        chatHistories[key].push(message);
    }
    trimHistory();
}

function importHistory(payload, options = {}) {
    const mode = options.mode || 'merge';
    if (!['merge', 'replace'].includes(mode)) {
        throw new Error('聊天历史导入模式无效');
    }
    if (mode === 'replace' && options.confirmed !== true) {
        throw new Error('替换导入需要明确确认');
    }
    const existing = getAllHistoryMessages();
    const mergeResult = mode === 'replace'
        ? historyStore.mergeImport([], payload)
        : historyStore.mergeImport(existing, payload);
    const nextMessages = mergeResult.messages;
    const affectedFiles = new Set();
    for (const message of existing) affectedFiles.add(historyStore.getHistoryFileName(message));
    for (const message of nextMessages) affectedFiles.add(historyStore.getHistoryFileName(message));

    historyStore.ensurePreviousDayBackup();
    rebuildChatHistories(nextMessages);
    for (const message of nextMessages) resetPiSessionForMessage(message);
    saveHistory(Array.from(affectedFiles));
    if (!flushHistorySave()) throw new Error('聊天历史保存失败');
    return {
        importedCount: mergeResult.importedCount,
        skippedCount: mergeResult.skippedCount,
        history: getHistory()
    };
}

function exportUserConfig() {
    if (!flushHistorySave()) throw new Error('聊天历史保存失败');
    return historyStore.createUserConfigExport();
}

// 全量导出只刷新确有待保存的聊天，不能因一次备份把磁盘历史重写成裁剪后的内存快照。
function flushPendingHistoryForBackup() {
    if (!historySaveTimer && pendingChangedHistoryFiles.size === 0) return;
    if (!flushHistorySave()) throw new Error('聊天历史保存失败，未生成全量备份');
}

function importUserConfig(payload, options = {}) {
    if (!flushHistorySave()) throw new Error('聊天历史保存失败');
    const result = historyStore.importUserConfig(payload, options);
    pendingChangedHistoryFiles.clear();
    loadHistory();
    loadSession();
    loadCommands();
    loadTemplates();
    loadImportantRecords();
    loadResponsesSessionState();
    return result;
}

module.exports = {
    init,
    shutdown,
    getConfig,
    getContextUsage,
    setConfig,
    pickGlobalChatConfig,
    getProfiles,
    setProfiles,
    normalizeLlmProfile,
    switchProfile,
    getActiveProfile,
    getProfileByName,
    getTemplates,
    setTemplates,
    addTemplate,
    removeTemplate,
    getTemplateByName,
    getGroupSystemPrompt,
    getTemplateSystemPrompt,
    getHistory,
    filterHistoryByScope,
    pruneHistorySessions,
    validateHistoryScope,
    clearHistory,
    deleteConversationRound,
    getConversationRoundRemoval,
    buildAgentPrompt,
    getSession,
    setSession,
    setMode,
    getCommands,
    setCommands,
    addCommand,
    removeCommand,
    getImportantRecords,
    addImportantRecord,
    addMessage,
    updateMessage,
    mergeSessionEntries,
    recoverSessionsFromHistory,
    flattenSessionEntries,
    listSessions,
    listAllSessions,
    createSession,
    deleteSession,
    switchSession,
    getSessionHistory,
    exportHistory,
    importHistory,
    exportUserConfig,
    flushPendingHistoryForBackup,
    importUserConfig,
    chat,
    chatStream,
    buildResponsesPayload,
    extractResponsesText,
    parseThinkOutput,
    stripThinkBlocks,
    createThinkOutputFilter,
    normalizeChatTransport,
    isSentenceEnd,
    splitIntoSentences
};
