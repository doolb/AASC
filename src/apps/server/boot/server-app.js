const express = require('express');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('node:child_process');
const { pipeline } = require('stream');
const multer = require('multer');
// 全量恢复只能在旧进程退出后、任何配置缓存加载前应用，避免服务启动又写回旧值。
const { createFullConfigBackupService, applyPendingConfigImport } = require('../modules/config/full-config-backup-service');
const configImportResult = applyPendingConfigImport();
if (configImportResult) {
    const output = configImportResult.status === 'failed' ? console.error : console.log;
    output(`[ConfigBackup] 启动前恢复 status=${configImportResult.status}${configImportResult.message ? ` error=${configImportResult.message}` : ''}`);
}
const config = require('../modules/config/config-app-service');
const { createMediaLoopService, createMediaLoopToken, normalizeMediaLoop } = require('../modules/media/media-loop-control');
const { normalizeDisplayMediaMessage } = require('../modules/media/display-media-payload');
const mediaLoopService = createMediaLoopService({ persist: persistDisplayState, broadcast: broadcastToControls, send: sendToDisplay });
const { createVideoBlackBordersControl, normalizeEnabled: normalizeAutoBlackBorders } = require('../modules/media/video-black-borders-control');
const videoBlackBordersControl = createVideoBlackBordersControl({ persist: persistDisplayState, broadcast: broadcastToControls, send: sendToDisplay });
const { isControlTheme, normalizeControlTheme } = require('../modules/config/control-theme-config');
const { USER_CONFIG_DIR } = require('../modules/config/user-config-paths');
const { createGomokuGameService } = require('../modules/game/gomoku-game-service');
const { createGomokuDisplayDemoService, isLoopbackAddress } =
    require('../modules/game/gomoku-display-demo-service');
const { createSubAiChatBridge } = require('../modules/sub-ai/sub-ai-chat-bridge');
const { createMotionCoordinator } = require('../modules/sub-ai/motion-coordinator');
const { createSubAiTaskService } = require('../modules/sub-ai/sub-ai-task-service');
const { createChatImageAssets } = require('../modules/sub-ai/chat-image-assets');
const { createChatVideoAssets } = require('../modules/sub-ai/chat-video-assets');
const { createChatMediaGc } = require('../modules/sub-ai/chat-media-gc');
const { createChatAttachmentService } = require('../modules/sub-ai/chat-attachment-service');
const { createNativeChatImages } = require('../modules/sub-ai/native-chat-images');
const { runGameAwareChat } = require('../modules/game/game-chat-bridge');
const { createChatContextUsageService, resolveChatContextOptions, normalizeContextScope } = require('../modules/chat/chat-context-usage');
const { createChatHistoryClearService } = require('../modules/chat/chat-history-clear-service');
const { createDataRepairRunner } = require('../modules/data-repair/data-repair-js-runner');
const { createChat2ApiRuntime } = require('../modules/chat2api/chat2api-runtime');
const { createDoubaoWebViewSettings } = require('../modules/chat2api/chat2api-doubao-webview-settings');
const LogFileWriter = require('../../../framework/observability/log-file-writer');
const voiceprintStore = require('../modules/voiceprint/voiceprint-store');
// 声纹权威库变更时广播：让所有显示端重拉权威库重建本地 SpeakerEmbeddingManager
voiceprintStore.onChange(() => broadcastVoiceprintDbUpdated());

// 统一保留显示原文，只把Markdown正文送入语音引擎。
const { toSpeechText, splitSpeechSegments } = require('../../../core/utils/markdown-speech');
const stripMarkdown = toSpeechText;
const tts = require('../../../external/tts/tts-service');
const ttsAudioCache = require('../../../external/tts/tts-audio-cache');
const { normalizeAudioCacheMaxMiB } = require('../../../external/tts/tts-audio-cache-config');
const { serveTtsAudio } = require('../modules/tts/tts-audio-http');
const asr = require('../../../external/asr/asr-service');
const { createGpuInferenceConfig } = require('../modules/config/gpu-inference-config');
const timeListener = require('../../web-mediacenter/modules/time/time-listener-app-service');
const chat = require('../../../external/llm/llm-service');
const reminder = require('../../web-mediacenter/modules/reminder/reminder-app-service');
const voiceCommand = require('../../web-mediacenter/modules/voice/voice-command-app-service');
const {
    CONVERSATION_TIMEOUT_MS,
    TEMPORARY_CONVERSATION_WINDOW_MS,
    createConversationState,
    buildManualChatVoiceConversationUpdates,
    reduceConversationInput
} = require('../modules/voice/display-voice-conversation');
const {
    DEFAULT_TEMPORARY_HISTORY_GROUPS,
    DEFAULT_TEMPORARY_CONTEXT_GROUPS,
    normalizeTemporaryConversationHistoryConfig,
    getContinuousTemporaryConversationHistory
} = require('../modules/voice/temporary-conversation-history');
const {
    beginRepairModeEntry,
    verifyRepairModePassword,
    handleRepairModeInput
} = require('../modules/voice/repair-mode');
const {
    createPublicRepairModeConfig,
    updateRepairModeConfig
} = require('../modules/voice/repair-mode-config');
const {
    AUTO_CONFIRMATION_WINDOW_MS,
    MANUAL_CONFIRMATION_TIMEOUT_MS,
    createPendingConversationConfirmation,
    markConversationConfirmationTtsFinished,
    normalizeConversationConfirmationMode,
    parseConversationConfirmationAction,
    resolveConversationConfirmation
} = require('../modules/voice/conversation-confirmation');
const {
    createSameSpeakerVoiceInputDeduplicator
} = require('../modules/voice/voice-input-deduplicator');
const {
    mergeVoiceprintSegments
} = require('../modules/voice/voiceprint-segment-grouper');
const {
    formatAsrResultLog,
    normalizeElapsedMs
} = require('../modules/asr/asr-result-log-formatter');
const {
    normalizeConfig: normalizeAsrLongQueueConfig,
    audioDurationMs,
    createDisplayAsrLongQueue,
    createDisplayAsrLongQueueSettings
} = require('../modules/asr/display-asr-long-queue');
const { MediaLibraryManager } = require('../../web-mediacenter/modules/media/media-library-app-service');
const { createDisplayLocalRouter, listDisplayLibraries, createDisplayPlaylistRequestHandler, invalidateDisplayPlaylistRequest } = require('../modules/media/display-local-media');
const { resolveSourceProxyUrl, createSourceHttpClient } = require('../modules/media/web-proxy');
const { ensureWebProxyMigration, createWebProxySettings } = require('../modules/media/web-proxy-settings');
const { detectMediaType, createUploadedMediaData } = require('../modules/media/upload-media-metadata');
const { SubServerManager } = require('../../../framework/cluster/sub-server-manager');
const { AascServerRegistry } = require('../../../framework/aasc/server-registry');
const {
    AascMediaIndexService,
    normalizeRemoteMediaUrl
} = require('../../../framework/aasc/media-index-service');
const {
    buildRemoteMediaProxyPath,
    createRemoteMediaLibraryHandlers,
    requestRemoteMediaLibrary
} = require('../../../framework/aasc/remote-media-library');
const { AascTaskRouter } = require('../../../framework/aasc/task-router');
const { AascNodeSession } = require('../../../framework/aasc/node-session');
const { normalizeNodeRegistration } = require('../../../framework/aasc/node-protocol');
const { AascNodeConnector } = require('../../../framework/aasc/node-connector');
const { buildNormalReplayMessages } = require('../../../framework/aasc/media-replay');
const { ServerReleaseService } = require('../modules/aasc/server-release-service');
const { TaskDependencyManager } = require('../modules/aasc/task-dependency-manager');
const { getRuntimeVersionInfo } = require('../modules/aasc/runtime-version-info');
const { requestManagedUpdate } = require('../modules/aasc/subserver-update-request');
const { createAndroidSafControl } = require('../modules/aasc/android-saf-control');
const {
    createAndroidCapabilityUnavailableError,
    getAndroidNodePolicy
} = require('../modules/runtime/android-node-capability-policy');
const { WSViewBindServer } = require('../../../core/viewbind');
const LogBuffer = require('../../../framework/observability/log-buffer');
const SystemMonitor = require('../../../framework/observability/system-monitor');
const LogBrain = require('../../../framework/observability/log-brain');
const { registerLogBrainApi } = require('../api/log-brain-api');
const TaskManager = require('../modules/task-engine/task-manager');
const { createChat2ApiGateway } = require('../modules/chat2api/chat2api-gateway');
const { registerTaskHandlers } = require('../modules/task-engine/web-socket-handler');
const AiRolesService = require('../modules/ai-roles/ai-roles-service');
const AgentBackendClient = require('../modules/ai-roles/agent-backend-client');
const { CodexRuntimeManager } = require('../modules/chat/codex-runtime-manager');
const { PiRuntimeManager } = require('../modules/chat/pi-runtime-manager');
const { PiProfileConfig } = require('../modules/chat/pi-profile-config');
const { createReasoningPreview } = require('../modules/chat/chat-reasoning-preview');
const { createChatModelTierService } = require('../modules/chat/chat-model-tier-service');
const { createAgentTtsStream } = require('../modules/chat/agent-chat-tts');
const { createTextMediaTtsService } = require('../modules/media/text-media-tts-service');
const { createProviderRegistry } = require('../modules/tts/tts-provider-registry');
const { createTtsProviderService } = require('../modules/tts/tts-provider-service');
const { createTtsProviderWs } = require('../modules/tts/tts-provider-ws');
const { createChat2ApiSpeechService } = require('../modules/chat2api/chat2api-speech-service');
const { createSpeechUpstreamController } = require('../modules/chat2api/chat2api-speech-upstream');
const { BUSINESS_TYPES } = require('../modules/tts/tts-provider-policy');
const { filterQwenChatSpeechText } = require('../modules/tts/qwen-chat-text-filter');
const { createManualChatTtsService } = require('../modules/chat/chat-manual-tts');
const { resolveChatReplyTtsOptions } = require('../modules/chat/chat-reply-tts-context');
const { generateChatTtsActions } = require('../modules/chat/chat-tts-actions');
const { adjustWavVolume, decodeAudio } = require('../modules/tts/tts-provider-http');
const { resolveVoicePlaybackTarget } = require('../modules/media/voice-playback-router');
const { normalizeTtsPauseText } = require('../modules/media/tts-text-normalizer');
const { normalizeDisplayCpuStatus, getDisplayTtsConcurrency } = require('../modules/media/display-cpu-status');
const { createOrderedTaskScheduler } = require('../modules/media/ordered-task-scheduler');
const {
    DEFAULT_VROID_MODEL_URL,
    MAX_MODEL_BYTES,
    createStaticMmdModelProfile,
    createVroidModelProfile,
    decodeStaticMmdModel,
    readGlbChunks,
    readModelStream,
    requestStaticMmdModelStream,
    restoreVroidPreviewMesh,
    requestVroidModelStream,
    unwrapVroidModelPayload
} = require('../modules/vrm/vroid-model-service');
const {
    STATIC_MMD_RELEASE,
    loadPreferredMmdResources,
    requestStaticMmdAsset,
    resolveStaticMmdAsset
} = require('../modules/mmd/mmd-resource-service');
const { createDisplayVoiceListeningConfig } = require('../modules/voice/display-voice-listening-config');
const { createAndroidControlPageAccess } = require('../modules/display/android-control-page-access');
const {
    ModelManifestService,
    YOLO_MODEL_IDS
} = require('../modules/model-distribution/model-manifest-service');
const { LlmModelManifestService } = require('../modules/llm/llm-model-manifest-service');
const { LlmRouter } = require('../modules/llm/llm-router');
const {
    LlmGatewayService,
    createGatewayError,
    createOpenAiErrorBody
} = require('../modules/llm/llm-gateway-service');
const { isPunctuationOnly } = require('../../../core/utils/sentence-splitter');
const {
    registerTextMediaDisplayHandlers,
    handleTextMediaDisplayMessage,
    handleTextMediaControlMessage
} = require('../modules/media/text-media-ws-integration');
const { shouldSkipDisplayTts } = require('../modules/tts/display-tts-policy');
const registerAiRoleHandlers = require('../modules/ai-roles/ai-roles-ws-handler');
const ServerTUI = require('../../../framework/observability/server-tui');
const { installConsoleRedirect } = require('../../../framework/observability/console-redirect');

// 默认使用普通日志输出；只有显式 --tui 才启用控制台界面，--no-tui 始终优先关闭。
const useTUI = process.argv.includes('--tui') && !process.argv.includes('--no-tui');
const tui = new ServerTUI({ enabled: useTUI });

// 热更新代码存放在版本目录，但配置和运行数据必须继续固定在 Runtime 根目录。
const CODE_ROOT = path.resolve(__dirname, '../../../..');
const PROJECT_ROOT = path.resolve(process.env.AASC_PROJECT_ROOT || CODE_ROOT);
const NODE_MODULES_ROOT = path.resolve(process.env.AASC_NODE_MODULES_DIR || path.join(PROJECT_ROOT, 'node_modules'));
// 在监听端口和恢复任务之前校验固定任务组合，失败由Android健康检查回滚。
const taskCodeCatalog = require('../modules/task-engine/task-code-catalog').getTaskCodeCatalog();

config.loadConfig();
ensureWebProxyMigration({
    get: (key, fallback) => config.get(key, fallback),
    set: (key, value) => config.set(key, value)
});
const ANDROID_NODE_POLICY = getAndroidNodePolicy();
const OFFLINE_NODE_MODE = process.env.AASC_OFFLINE_MODE === '1';

const logBuffer = new LogBuffer({ maxSize: 1000 });
const logFileWriter = new LogFileWriter(path.join(PROJECT_ROOT, 'logs'));
let logBlocklist = config.get('logBlocklist', []);
logBuffer.onLogEntry(entry => {
    if (logBlocklist.includes(entry.category)) return;
    logFileWriter.add(entry);
});
const systemMonitor = new SystemMonitor({ intervalMs: 5000 });
const logBrain = new LogBrain({
    logSource: logBuffer,
    statsSource: systemMonitor,
    maxContextEntries: 500,
    errorThreshold: config.get('logBrain.errorThreshold', 1),
    warnThreshold: config.get('logBrain.warnThreshold', 20),
    memoryWarningThreshold: config.get('logBrain.memoryWarningThreshold', 85),
    defaultTimeRange: config.get('logBrain.defaultTimeRange', '10m')
});

// 日志上报配置存储
const logReportStore = {
    display: config.get('logReportDisplay', { enabled: false, level: 'error' }),
    displayOverrides: new Map(),
    control: config.get('logReportControl', { enabled: false, level: 'error' })
};
const LOG_LEVEL_WEIGHT = { error: 4, warn: 3, info: 2, debug: 1 };
function isLevelEnabled(configLevel, logLevel) {
    return (LOG_LEVEL_WEIGHT[logLevel] || 0) >= (LOG_LEVEL_WEIGHT[configLevel] || 0);
}
function generateCorrelationId(type) {
    return `${type}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
}
function sendLogReportConfigToDisplay(displayId, config) {
    const displayData = displayClients.get(displayId);
    if (displayData && displayData.ws.readyState === WebSocket.OPEN) {
        displayData.ws.send(JSON.stringify({ type: 'logReportConfig', enabled: config.enabled, level: config.level }));
    }
}
function getDisplayLogReportConfig(displayId) {
    return logReportStore.displayOverrides.get(displayId) || logReportStore.display;
}
function sendLogReportConfigToAllDisplays() {
    displayClients.forEach((_, displayId) => {
        sendLogReportConfigToDisplay(displayId, getDisplayLogReportConfig(displayId));
    });
}

function sendCpuConfigToDisplay(displayId, cpuConfigMessage = null) {
    const displayData = displayClients.get(displayId);
    if (displayData && displayData.ws.readyState === WebSocket.OPEN) {
        const message = cpuConfigMessage || config.createCpuConfigMessage(config.getCpuAffinityConfig());
        displayData.ws.send(JSON.stringify(message));
    }
}

function sendCpuConfigToAllDisplays(cpuConfigMessage = null) {
    displayClients.forEach((_, displayId) => {
        sendCpuConfigToDisplay(displayId, cpuConfigMessage);
    });
}

function log(category, message, extra) {
    const timestamp = new Date().toTimeString().split(' ')[0];
    const entry = logBuffer.add(category, message, extra);
    logBrain.ingest(entry);
    if (useTUI) {
        tui.addLog(category, message);
    } else {
        console.log(`${timestamp} [${category}] ${message}`);
    }
}

function logError(category, message, extra) {
    const timestamp = new Date().toTimeString().split(' ')[0];
    const entry = logBuffer.add(category, message, extra);
    logBrain.ingest(entry);
    if (useTUI) {
        tui.addLog(category, message);
    } else {
        console.error(`${timestamp} [${category}] ${message}`);
    }
}

// TUI 模式下重定向 console.*，避免第三方库破坏 blessed 渲染
installConsoleRedirect({
    enabled: useTUI,
    writeLog: (level, message) => {
        const category = (level === 'error') ? '错误' : '系统';
        tui.addLog(category, message);
    }
});

function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + 'B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + 'KB';
    return (bytes / (1024 * 1024)).toFixed(1) + 'MB';
}

function getRssLayout() {
    try {
        const smaps = fs.readFileSync('/proc/self/smaps_rollup', 'utf8');
        const rss = smaps.match(/Rss:\s+(\d+)/);
        const pss = smaps.match(/Pss:\s+(\d+)/);
        const heap = process.memoryUsage();
        const mb = (v) => (v / 1024).toFixed(0);
        let parts = [];
        if (rss) parts.push(`RSS:${mb(rss[1])}MB`);
        if (pss) parts.push(`PSS:${mb(pss[1])}MB`);
        parts.push(`Heap:${(heap.heapUsed/1024/1024).toFixed(1)}MB`);
        parts.push(`Ext:${(heap.external/1024/1024).toFixed(1)}MB`);
        return parts.join(' ');
    } catch (e) {
        const heap = process.memoryUsage();
        return `Heap:${(heap.heapUsed/1024/1024).toFixed(1)}MB Ext:${(heap.external/1024/1024).toFixed(1)}MB`;
    }
}

function getTopSmapsRss(topN = 8) {
    try {
        const smaps = fs.readFileSync('/proc/self/smaps', 'utf8');
        const regions = [];
        let current = null;
        const lines = smaps.split('\n');
        for (const line of lines) {
            const addrMatch = line.match(/^([0-9a-f]+)-([0-9a-f]+)\s+(.{4})\s+.+?\s+.+?\s+(\d+)\s+(.*)$/);
            if (addrMatch) {
                if (current && current.rss > 1024) regions.push(current);
                const path = addrMatch[5] || '';
                const perms = addrMatch[3];
                current = { name: path ? `${path}(${perms})` : `[anon](${perms})`, rss: 0 };
            } else if (current && line.startsWith('Rss:')) {
                const v = parseInt(line.match(/\d+/)?.[0] || '0', 10);
                if (!isNaN(v)) current.rss = v;
            }
        }
        if (current && current.rss > 1024) regions.push(current);
        regions.sort((a, b) => b.rss - a.rss);
        const mb = (v) => (v / 1024).toFixed(1);
        return regions.slice(0, topN).map(r => `${r.name}:${mb(r.rss)}MB`).join(' ');
    } catch (e) {
        return `[smaps解析失败: ${e.message}]`;
    }
}

const app = express();

const PORT = config.normalizeServerPort(
    config.get('server.port', config.getDefaultServerPort()),
    config.getDefaultServerPort()
);
const serverReleaseService = new ServerReleaseService({
    projectRoot: PROJECT_ROOT,
    version: process.env.AASC_SERVER_VERSION || null
});
const taskDependencyManager = new TaskDependencyManager({ projectRoot: PROJECT_ROOT, codeRoot: CODE_ROOT,
    nodeModulesRoot: NODE_MODULES_ROOT, runtime: { android: ANDROID_NODE_POLICY.enabled } });
const RES_DIR = path.join(PROJECT_ROOT, 'res');
const MMD_STATIC_CACHE_DIR = path.join(RES_DIR, 'temp', 'mmd-static-cache');
const modelManifestService = new ModelManifestService({
    modelRoot: path.join(RES_DIR, 'models')
});
const UPLOADS_DIR = path.join(RES_DIR, 'uploads');
const chatImageControllers = new Map();
const chatMediaGc = createChatMediaGc({ uploadsDir: UPLOADS_DIR, historyDir: USER_CONFIG_DIR,
    liveHistory: () => chat.getHistory(), onError: error => logError('Chat', `媒体回收暂停：${error.message}`) });
const imageAssetsStore = createChatImageAssets({ directory: path.join(UPLOADS_DIR, 'chat-images') });
const chatImageAssets = { ...imageAssetsStore, save: (...args) => chatMediaGc.write(async () => chatMediaGc.protect(await imageAssetsStore.save(...args))) };
const videoAssetsStore = createChatVideoAssets({ directory:path.join(UPLOADS_DIR,'chat-videos'),imageAssets:chatImageAssets });
const chatVideoAssets = { save: (...args) => chatMediaGc.write(async () => chatMediaGc.protect(await videoAssetsStore.save(...args))) };
const chatAttachments = createChatAttachmentService({ uploadsDir: UPLOADS_DIR, gc: chatMediaGc });
const ASR_TEMP_DIR = path.join(RES_DIR, 'temp', 'asr');
const HTTP_UPLOAD_TEMP_DIR = path.join(RES_DIR, 'temp', 'uploads');
const VOICEPRINT_TEMP_DIR = path.join(RES_DIR, 'temp', 'voiceprint');

const sslKeyPath = path.join(RES_DIR, 'certs', 'key.pem');
const sslCertPath = path.join(RES_DIR, 'certs', 'cert.pem');

let server;
let useHttps = false;

if (fs.existsSync(sslKeyPath) && fs.existsSync(sslCertPath)) {
    const sslOptions = {
        key: fs.readFileSync(sslKeyPath),
        cert: fs.readFileSync(sslCertPath)
    };
    server = https.createServer(sslOptions, app);
    useHttps = true;
} else {
    server = http.createServer(app);
    useHttps = false;
}

const wss = new WebSocket.Server({ server, maxPayload: 500 * 1024 * 1024 });
let gomokuDisplayDemo = null;
// 按显示端串行处理点击棋步，锁覆盖用户落子及其触发的整轮 AI 聊天。
const pendingGameMoves = new Map();
const gomokuGame = createGomokuGameService({
    filePath: path.join(USER_CONFIG_DIR, 'games', 'gomoku.json'),
    onUpdate: (displayId, message) => {
        if (message?.type === 'gameCleared') pendingGameMoves.delete(displayId);
        // 真实棋局更新优先于临时演示；直接恢复最新快照，避免与演示版本混用。
        const interruptedDemo = gomokuDisplayDemo?.cancelForRealUpdate(displayId);
        sendToDisplay(displayId, interruptedDemo ? gomokuGame.snapshot(displayId) || message : message);
    }
});
const chatHistoryClear = createChatHistoryClearService({ chat, gameService: gomokuGame });
const chatContextUsage = createChatContextUsageService({ chat,
    getGameSnapshot: displayId => gomokuGame.snapshot(displayId),
    getTemporaryConversation: () => ({ ...temporaryConversation,
        history: getTemporaryConversationHistoryContext() })
});
gomokuDisplayDemo = createGomokuDisplayDemoService({
    getSnapshot: displayId => gomokuGame.snapshot(displayId),
    sendToDisplay: (displayId, message) => sendToDisplay(displayId, message),
    isOnline: displayId => displayClients.get(displayId)?.ws?.readyState === WebSocket.OPEN
});

if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

if (!fs.existsSync(ASR_TEMP_DIR)) {
    fs.mkdirSync(ASR_TEMP_DIR, { recursive: true });
}

if (!fs.existsSync(VOICEPRINT_TEMP_DIR)) {
    fs.mkdirSync(VOICEPRINT_TEMP_DIR, { recursive: true });
}

let displayClients = new Map();
// LLM chunk 只用于流式转发，不逐片段写入服务端日志；按显示端和 requestId 临时聚合，完成时只记录一次。
const llmLogBuffers = new Map();
function getLlmLogBufferKey(displayId, requestId) {
    return displayId && requestId ? `${displayId}:${requestId}` : null;
}
function appendLlmLogChunk(displayId, requestId, text) {
    const key = getLlmLogBufferKey(displayId, requestId);
    if (!key || typeof text !== 'string') return;
    const current = llmLogBuffers.get(key) || '';
    llmLogBuffers.set(key, current + text);
}
function consumeLlmLogText(displayId, requestId, fallbackText = '') {
    const key = getLlmLogBufferKey(displayId, requestId);
    if (!key) return fallbackText;
    const bufferedText = llmLogBuffers.get(key) || '';
    llmLogBuffers.delete(key);
    return typeof fallbackText === 'string' && fallbackText.length > 0
        ? fallbackText
        : bufferedText;
}
function clearLlmLogBuffersForDisplay(displayId) {
    const prefix = `${displayId}:`;
    for (const key of llmLogBuffers.keys()) {
        if (key.startsWith(prefix)) llmLogBuffers.delete(key);
    }
}
// 多个显示端同时听到同一注册说话人时，服务端只让首个结果进入广播和命令链路。
// 去重器只保存短文本元数据，不保存音频；声纹关闭或未匹配时由调用方跳过去重。
const sameSpeakerVoiceInputDeduplicator = createSameSpeakerVoiceInputDeduplicator();
// 跨显示端 TTS 播报状态：按“播放目标 + 播放 ID”维护会话和超时，避免录音端因旧客户端不回报而永久暂停。
const voiceTtsPlaybackTimers = new Map();
// 按语音来源保存最近一次实际播放目标，停止命令需要停止当前真实目标而不是重新广播。
const voicePlaybackTargetsByOrigin = new Map();
const VOICE_TTS_PLAYBACK_TIMEOUT_MS = 120000;
const DISPLAY_RECORDING_MODES = Object.freeze(['asr', 'single', 'realtime']);
const DISPLAY_RECORDING_MAX_DURATION_MS = 60000;
const DISPLAY_RECORDING_CHUNK_MAX_LENGTH = 128 * 1024;
// 录音回传属于临时会话，键为 requestId，值中保留发起请求的控制端 socket，禁止广播音频数据。
const displayRecordingSessions = new Map();
let controlClients = new Set();
const gpuInferenceConfig = createGpuInferenceConfig({
    config, displays: displayClients, isControl: ws => controlClients.has(ws),
    persist: persistDisplayState, sendToDisplay, broadcast: broadcastToControls,
    changed: () => broadcastDisplayList()
});
const displayVoiceListeningConfig = createDisplayVoiceListeningConfig({
    displays: displayClients, isControl: (ws) => controlClients.has(ws),
    persist: persistDisplayState, sendToDisplay, broadcast: broadcastToControls
});
const { supportsDesktopLlm } = require('../modules/config/server-llm-config');
const desktopLlmSupported = supportsDesktopLlm(process, ANDROID_NODE_POLICY.enabled);
const { DesktopLlmExecutor, LOCAL_GPU_ID, MODEL_ID: DESKTOP_GPU_MODEL_ID } = require('../modules/llm/desktop-llm-executor');
const { DesktopModelPreparation } = require('../modules/llm/desktop-model-preparation');
const llmModelManifestService = new LlmModelManifestService({
    desktopModelId: desktopLlmSupported ? DESKTOP_GPU_MODEL_ID : null,
    modelRoot: path.join(RES_DIR, 'models', 'llm'),
    offlineModelMetadataPath: OFFLINE_NODE_MODE
        ? path.join(PROJECT_ROOT, 'offline-model-manifest.json')
        : null
});

// 默认映射属于网关入口配置：读取时始终回退为空数组，避免旧配置或损坏配置影响请求入口启动。
function getLlmDefaultModelMappings() {
    const mappings = config.get('llm.defaultModelMappings', []);
    return Array.isArray(mappings)
        ? mappings.map((mapping) => ({ ...mapping }))
        : [];
}

function createLlmDefaultModelMappingsMessage() {
    return {
        type: 'llm.defaultModelMappings',
        mappings: getLlmDefaultModelMappings()
    };
}

function getLlmDefaultModelMappingValidationContext() {
    const manifest = llmModelManifestService.createManifest({ includeIncomplete: true });
    const availableModelIds = manifest.models.map((model) => model.modelId);
    const reservedNames = manifest.models.flatMap((model) => [
        model.modelId,
        ...(Array.isArray(model.aliases) ? model.aliases : [])
    ]);
    return { availableModelIds, reservedNames };
}

const llmRouter = new LlmRouter({
    preferredDisplayId: 'server-gpu',
    maxQueueLength: config.get('llm.maxQueueLength', 16),
    logger: (event, data) => log('LLM', `${event}: ${JSON.stringify(data)}`)
});
const { DesktopVisionExecutor } = require('../modules/vision/desktop-vision-executor');
let desktopLlmExecutor = null;
let desktopVisionExecutor = null;

function getDesktopVisionExecutor() {
    if (ANDROID_NODE_POLICY.enabled || process.platform !== 'linux') return null;
    if (!desktopVisionExecutor) {
        desktopVisionExecutor = new DesktopVisionExecutor({
            yoloDir: path.join(RES_DIR, 'models', 'yolo11'),
            rapidocrDir: path.join(RES_DIR, 'models', 'rapidocr'),
            temporaryRoot: path.join(HTTP_UPLOAD_TEMP_DIR, 'desktop-vision'),
            ocrEnabled: true
        });
    }
    return desktopVisionExecutor;
}
let desktopLlmGeneration = 0;
let desktopLlmStartError = null;
const desktopModel = new DesktopModelPreparation({
    manifest: llmModelManifestService,
    modelId: DESKTOP_GPU_MODEL_ID,
    changed: status => {
        if (status.state === 'download_failed') logError('LLM GPU', status.error);
        if (status.state === 'prepared' && llmGatewayService.localExecutorUsers > 0) startDesktopLlmExecutor();
        broadcastToControls(serverLlmConfig.snapshot());
    }
});

function desktopModelStatus() {
    if (desktopModel.status?.state !== 'prepared') return desktopModel.status;
    if (desktopLlmStartError) return { state: 'not_ready', error: desktopLlmStartError };
    if (!desktopLlmExecutor) return desktopModel.status;
    const current = llmRouter.getDisplayStatus(LOCAL_GPU_ID);
    return current?.connected ? current : { state: 'loading' };
}

const llmGatewayService = new LlmGatewayService({
    modelManifestService: llmModelManifestService,
    router: llmRouter,
    sendToDisplay: (displayId, message) => displayId === LOCAL_GPU_ID
        ? desktopLlmExecutor?.send(message) === true : sendToDisplay(displayId, message),
    logger: (event, data) => log('LLM', `${event}: ${JSON.stringify(data)}`),
    requestTimeoutMs: config.get('llm.requestTimeoutMs', 120000),
    getDefaultModelMappings: getLlmDefaultModelMappings,
    localExecutorEnabled: desktopLlmSupported && config.get('llm.desktopGpuEnabled', false) === true,
    getLocalModelStatus: modelId => modelId === DESKTOP_GPU_MODEL_ID ? desktopModelStatus() : null,
    startLocalExecutor: startDesktopLlmExecutor,
    stopLocalExecutor: () => {
        desktopLlmGeneration++;
        desktopLlmStartError = null;
        llmGatewayService.handleDisplayDisconnect(LOCAL_GPU_ID);
        desktopLlmExecutor?.destroy();
        desktopLlmExecutor = null;
        broadcastToControls(serverLlmConfig.snapshot());
    }
});
function startDesktopLlmExecutor() {
    if (desktopLlmExecutor || !desktopLlmSupported || config.get('llm.desktopGpuEnabled', false) !== true) return;
    if (desktopModel.status?.state !== 'prepared') return;
    const generation = ++desktopLlmGeneration;
    desktopLlmStartError = null;
    const failed = error => {
        if (generation !== desktopLlmGeneration) return;
        desktopLlmStartError = error.message;
        logError('LLM GPU', `本机模型不可用: ${error.message}`);
        broadcastToControls(serverLlmConfig.snapshot());
    };
    try {
        const modelDirectory = llmModelManifestService.getModelDirectory(DESKTOP_GPU_MODEL_ID);
        const rawKernel = config.get('llm.desktopGpuKernel', 'auto');
        const kernel = ['auto', 'v2', 'v3'].includes(rawKernel) ? rawKernel : 'auto';
        const profileEnabled = config.get('llm.desktopGpuProfileEnabled', false) === true;
        desktopLlmExecutor = new DesktopLlmExecutor({ modelDirectory, kernel, profileEnabled,
            timeoutMs: config.get('llm.requestTimeoutMs', 120000),
            maxQueueLength: config.get('llm.maxQueueLength', 16),
            emit: message => {
                // 关闭或重建后到达的旧ready/流式回调不能复活已退休执行器。
                if (generation !== desktopLlmGeneration || config.get('llm.desktopGpuEnabled', false) !== true) return;
                llmGatewayService.handleDisplayMessage(LOCAL_GPU_ID, message);
                if (message.type === 'llm.status') {
                    desktopLlmStartError = null;
                    broadcastToControls({ type: 'llm.status', ...llmRouter.getDisplayStatus(LOCAL_GPU_ID) });
                    broadcastToControls(serverLlmConfig.snapshot());
                }
            } });
        desktopLlmExecutor.start().catch(failed);
        broadcastToControls(serverLlmConfig.snapshot());
    } catch (error) { failed(error); }
}
const { createServerLlmConfig } = require('../modules/config/server-llm-config');
const { ServerLlmBenchmark } = require('../modules/llm/server-llm-benchmark');
let desktopLlmBenchSuspended = false;
const serverLlmBenchmark = new ServerLlmBenchmark({
    getModelDirectory: () => llmModelManifestService.getModelDirectory(DESKTOP_GPU_MODEL_ID),
    isSupported: () => desktopLlmSupported,
    isModelReady: () => desktopModel.status?.state === 'prepared',
    getCurrentKernel: () => {
        const raw = config.get('llm.desktopGpuKernel', 'auto');
        return ['auto', 'v2', 'v3'].includes(raw) ? raw : 'auto';
    },
    suspendExecutor: async () => {
        desktopLlmBenchSuspended = Boolean(desktopLlmExecutor);
        if (desktopLlmExecutor) {
            desktopLlmGeneration++;
            desktopLlmStartError = null;
            llmGatewayService.handleDisplayDisconnect(LOCAL_GPU_ID);
            desktopLlmExecutor.destroy();
            desktopLlmExecutor = null;
            broadcastToControls(serverLlmConfig.snapshot());
        }
    },
    restoreExecutor: async () => {
        const shouldRestore = desktopLlmBenchSuspended || (llmGatewayService.localExecutorUsers > 0);
        desktopLlmBenchSuspended = false;
        if (shouldRestore && desktopLlmSupported && config.get('llm.desktopGpuEnabled', false) === true && desktopModel.status?.state === 'prepared') {
            startDesktopLlmExecutor();
        }
        broadcastToControls(serverLlmConfig.snapshot());
    },
    onStateChange: state => {
        broadcastToControls({ type: 'serverLlmBenchmarkStatus', benchmark: state });
        broadcastToControls(serverLlmConfig.snapshot());
    }
});
const serverLlmConfig = createServerLlmConfig({ config,
    isControl: ws => controlClients.has(ws), broadcast: value => broadcastToControls(value),
    benchmark: serverLlmBenchmark,
    changed: (enabled, meta) => {
        desktopModel.setEnabled(enabled && desktopLlmSupported);
        llmGatewayService.setLocalExecutorEnabled(enabled);
        // 切换内核或性能分析开关后，安全销毁旧执行器释放显存并按新配置单次重载
        if (meta?.reloadNeeded && desktopLlmExecutor) {
            desktopLlmGeneration++;
            desktopLlmStartError = null;
            llmGatewayService.handleDisplayDisconnect(LOCAL_GPU_ID);
            desktopLlmExecutor.destroy();
            desktopLlmExecutor = null;
            if (llmGatewayService.localExecutorUsers > 0 && desktopModel.status?.state === 'prepared') {
                startDesktopLlmExecutor();
            } else {
                broadcastToControls(serverLlmConfig.snapshot());
            }
        }
    },
    supported: desktopLlmSupported,
    getStatus: desktopModelStatus });
// 热更新保留已开启配置。等服务同步初始化结束后再广播，下载不阻塞启动和健康检查。
setImmediate(() => desktopModel.setEnabled(desktopLlmSupported && config.get('llm.desktopGpuEnabled', false) === true));
const PLAYBACK_PROGRESS_PERSIST_INTERVAL_MS = 1000;
const displayProgressPersistAt = new Map();
const displayConversationTimers = new Map();
const displayConversationTtsPlaybackKeys = new Map();
const displayConversationTtsGenerationTokens = new Map();
// 临时模式是服务端唯一的全局会话实例，所有显示端和控制端共享这份快照。
let temporaryConversation = {
    id: null,
    startedAt: null,
    displayId: null,
    roleName: null,
    templateId: null,
    messages: []
};
// 临时模式首次响应使用短句候选池，避免每次唤醒都重复相同播报。
const TEMPORARY_WAKE_PROMPTS = Object.freeze([
    '嗯，我在',
    '啊，我在',
    '我在呢',
    '在呢',
    '听着呢'
]);
const TEMPORARY_CONTENT_ACK_PROMPTS = Object.freeze([
    '好的',
    '收到',
    '明白',
    '好嘞',
    '没问题',
    '交给我吧'
]);

function pickTemporaryPrompt(prompts) {
    const index = Math.floor(Math.random() * prompts.length);
    return prompts[index] || prompts[0];
}
const pendingConversationConfirmations = new Map();
const conversationConfirmationTimers = new Map();
const repairModeStates = new Map();
const repairModeTimers = new Map();
const activeRepairModeDisplays = new Set();
let repairModeTtsSuppressed = false;
const REPAIR_PASSWORD_TIMEOUT_MS = 30000;
const REPAIR_SESSION_TIMEOUT_MS = CONVERSATION_TIMEOUT_MS;
const MIN_VOICE_CONVERSATION_WINDOW_MS = 1000;
const MAX_VOICE_CONVERSATION_WINDOW_MS = 3600000;
let conversationConfirmationMode = normalizeConversationConfirmationMode(
    config.get('voiceCommand.conversationConfirmationMode', 'off')
);

function normalizeVoiceConversationWindowMs(value, fallbackMs) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallbackMs;
    return Math.min(
        MAX_VOICE_CONVERSATION_WINDOW_MS,
        Math.max(MIN_VOICE_CONVERSATION_WINDOW_MS, Math.round(number))
    );
}

function normalizeAddressedGroupMode(value) {
    return value === 'oneShot' ? 'oneShot' : 'temporary';
}

function getVoiceConversationWindowConfig() {
    const temporaryWindowMs = normalizeVoiceConversationWindowMs(
        config.get('voiceCommand.temporaryConversationWindowMs', TEMPORARY_CONVERSATION_WINDOW_MS),
        TEMPORARY_CONVERSATION_WINDOW_MS
    );
    const conversationWindowMs = normalizeVoiceConversationWindowMs(
        config.get('voiceCommand.conversationWindowMs', CONVERSATION_TIMEOUT_MS),
        CONVERSATION_TIMEOUT_MS
    );
    return {
        temporaryWindowSeconds: Math.round(temporaryWindowMs / 1000),
        conversationWindowSeconds: Math.round(conversationWindowMs / 1000),
        addressedGroupMode: normalizeAddressedGroupMode(
            config.get('voiceCommand.addressedGroupMode', 'temporary')
        ),
        ...normalizeTemporaryConversationHistoryConfig({
            temporaryHistoryGroups: config.get(
                'voiceCommand.temporaryHistoryGroups',
                DEFAULT_TEMPORARY_HISTORY_GROUPS
            ),
            temporaryContextGroups: config.get(
                'voiceCommand.temporaryContextGroups',
                DEFAULT_TEMPORARY_CONTEXT_GROUPS
            )
        })
    };
}

function getVoiceConversationWindowMs(windowType) {
    const configKey = windowType === 'temporary'
        ? 'voiceCommand.temporaryConversationWindowMs'
        : 'voiceCommand.conversationWindowMs';
    const fallbackMs = windowType === 'temporary'
        ? TEMPORARY_CONVERSATION_WINDOW_MS
        : CONVERSATION_TIMEOUT_MS;
    return normalizeVoiceConversationWindowMs(config.get(configKey, fallbackMs), fallbackMs);
}

function setVoiceConversationWindowConfig(data, source = 'control') {
    const current = getVoiceConversationWindowConfig();
    const temporaryWindowSeconds = data?.temporaryWindowSeconds === undefined
        ? current.temporaryWindowSeconds
        : Math.round(Math.min(3600, Math.max(1, Number(data.temporaryWindowSeconds))));
    const conversationWindowSeconds = data?.conversationWindowSeconds === undefined
        ? current.conversationWindowSeconds
        : Math.round(Math.min(3600, Math.max(1, Number(data.conversationWindowSeconds))));
    const normalizedTemporarySeconds = Number.isFinite(temporaryWindowSeconds)
        ? temporaryWindowSeconds
        : current.temporaryWindowSeconds;
    const normalizedConversationSeconds = Number.isFinite(conversationWindowSeconds)
        ? conversationWindowSeconds
        : current.conversationWindowSeconds;
    const addressedGroupMode = normalizeAddressedGroupMode(
        data?.addressedGroupMode === undefined
            ? current.addressedGroupMode
            : data.addressedGroupMode
    );
    const historyConfig = normalizeTemporaryConversationHistoryConfig({
        temporaryHistoryGroups: data?.temporaryHistoryGroups === undefined
            ? current.temporaryHistoryGroups
            : data.temporaryHistoryGroups,
        temporaryContextGroups: data?.temporaryContextGroups === undefined
            ? current.temporaryContextGroups
            : data.temporaryContextGroups
    });

    config.set('voiceCommand.temporaryConversationWindowMs', normalizedTemporarySeconds * 1000);
    config.set('voiceCommand.conversationWindowMs', normalizedConversationSeconds * 1000);
    config.set('voiceCommand.addressedGroupMode', addressedGroupMode);
    config.set('voiceCommand.temporaryHistoryGroups', historyConfig.temporaryHistoryGroups);
    config.set('voiceCommand.temporaryContextGroups', historyConfig.temporaryContextGroups);
    const normalized = getVoiceConversationWindowConfig();
    broadcastToControls({
        type: 'voiceConversationConfig',
        ...normalized,
        source
    });
    return normalized;
}
let serverStartTime = Date.now();
let muteState = {
    isMuted: false,
    previousVolumes: new Map()
};
// 全局录音暂停只属于服务端运行时状态，服务端重启后按默认值恢复录音。
let globalRecordingPaused = false;

let wsServer = null;
let taskManager = null;
const runningChat2ApiRuntimes = new Set();
// 远程登录只有一个服务级槽位，单独管理浏览器，避免干扰豆包运行页面。
const { createRemoteBrowserSessions } = require('../modules/chat2api/chat2api-remote-browser-session');
const { getDoubaoWebTaskConfig } = require('../modules/chat2api/chat2api-doubao-web-task-registry');
const { createRemoteLoginSettings } = require('../modules/chat2api/chat2api-remote-login-settings');
const remoteLoginSettings = createRemoteLoginSettings({ config, broadcast: broadcastToControls, isControl: ws => controlClients.has(ws) });
const remoteLoginSessions = createRemoteBrowserSessions({
    getFrameSettings: remoteLoginSettings.get,
    getBrowserConfig: () => getDoubaoWebTaskConfig() || undefined,
    getRuntime: async instanceId => {
        if (typeof instanceId !== 'string' || !instanceId || instanceId.length > 256) return null;
        const instance = await taskManager?.getInstanceStatus('chat2api.proxy', instanceId);
        if (instance?.status !== 'running') return null;
        const port = Number(instance.params?.port);
        return [...runningChat2ApiRuntimes].find(runtime => {
            const status = runtime.getStatus();
            return status.running && status.address?.port === port;
        }) || null;
    }
});

const chatModelTierService = createChatModelTierService({
    config,
    getRuntime: () => [...runningChat2ApiRuntimes].reverse().find(runtime => runtime.getStatus().running) || null,
    getActiveProfile: () => chat.getProfileByName(chat.getActiveProfile()),
    // 只返回已加载模型。清单包含未下载的条目，不能仅以出现在清单中为准。
    getLocalGateway: () => {
        const running = llmGatewayService.localExecutorUsers > 0;
        const models = running ? llmModelManifestService.readDefinitions()
            .filter(model => model.enabled !== false && llmRouter.getCandidates(model.modelId).length > 0)
            .map(model => ({ id: model.modelId, name: model.displayName || model.modelId, images: model.multimodal === true })) : [];
        return { running, models, apiUrl: `${useHttps ? 'https' : 'http'}://127.0.0.1:${PORT}/v1` };
    },
    getLoginInstance: port => [...(taskManager?.instances.values() || [])].find(instance =>
        instance.taskName === 'chat2api.proxy' && instance.status === 'running' && Number(instance.params?.port) === port)?.instanceId,
    saveActiveModel: (model, preference, connection) => piProfileConfig.updateActiveModel(model, preference, connection),
    broadcast: message => {
        broadcastToControls(message);
        for (const [displayId] of displayClients) sendToDisplay(displayId, message);
    }
});
const motionCoordinator = createMotionCoordinator({ models: chatModelTierService.motion,
    send: (id, message) => sendToDisplay(id, message),
    publish: message => { broadcastToControls(message); sendToDisplay(message.displayId, message); } });
function resumeSavedChatVideos() {
    if(![...runningChat2ApiRuntimes].some(runtime=>runtime.getStatus().running&&runtime.videoService))return;
    for(const record of chat.getHistory()) {
        if(record.videoGeneration?.status!=='pending'||!record.videoGeneration.taskId||chatImageControllers.has(record.id))continue;
        const resumed=createNativeChatImages({chat,assets:chatImageAssets,videoAssets:chatVideoAssets,existingRecord:record,
            requestId:record.videoGeneration.requestId,controllers:chatImageControllers,
            isCurrent:()=>chat.getHistory().some(item=>item.id===record.id),
            waitVideo:(id,options)=>chatModelTierService.waitVideo(id,options),
            publish:message=>{broadcastToControls({type:'chatImageMessage',message});for(const [displayId]of displayClients)sendToDisplay(displayId,{type:'chatImageMessage',message});}});
        resumed.receiveVideos({status:'pending',taskId:record.videoGeneration.taskId});
        resumed.complete({content:record.content==='正在生成视频…'?'':record.content,reasoning:record.reasoning,speech:record.speech});
    }
}
async function broadcastChatModelTierAvailability() {
    try {
        resumeSavedChatVideos();
        const message = await chatModelTierService.snapshot();
        broadcastToControls(message);
        for (const [displayId] of displayClients) sendToDisplay(displayId, message);
    } catch (error) {
        logError('Chat', `模型档位可选 Provider 刷新失败: ${error.message}`);
    }
}
let aascNodeConnector = null;
// AI 角色面板：服务器只持有共享 IPC 客户端，实际 Claude/Codex Agent 由独立后端宿主进程管理。
// 声明在模块级——handleControlMessageFallback 在模块作用域引用 aiRoles，若只声明在 server.listen 回调里会出作用域。
const aiRoles = new AiRolesService({
    projectRoot: PROJECT_ROOT,
    // 全局设置只作为新建/重建角色的默认后端；AiRolesService 内存中的 bridge 不会因设置变化被替换。
    getAgentBackend: () => chat.getConfig().agentBackend || 'codex',
    // 工作 Agent 与普通聊天 Codex 共用 chat.codexProxy；已运行 bridge 不在运行中切换代理。
    getCodexProxy: () => config.get('chat.codexProxy', 'http://127.0.0.1:7899'),
    // Agent 的实际进程和 stdio 由独立后端宿主持有，服务器只保留 Unix Socket 客户端。
    agentBackendClient: new AgentBackendClient(),
    // APK 节点不启动 Claude/Codex 等外部 Agent；角色文件仍保留，便于代码包跨节点复用。
    disabled: ANDROID_NODE_POLICY.enabled
});
// 普通聊天的 Pi Agent 由服务器直接持有，和 AI 角色面板使用的后端宿主进程隔离。
const piProfileConfig = new PiProfileConfig({ chat, config, dependencies: taskDependencyManager,
    broadcast: message => {
        broadcastToControls(message);
        if (message.type === 'chatProfilesConfig') void broadcastChatModelTierAvailability();
    }, isControl: ws => controlClients.has(ws) });
const piRuntimeManager = new PiRuntimeManager({
    projectRoot: PROJECT_ROOT,
    ensureDependency: () => piProfileConfig.prepare()
});
const codexRuntimeManager = new CodexRuntimeManager({
    projectRoot: PROJECT_ROOT,
    proxy: config.get('chat.codexProxy', 'http://127.0.0.1:7899'),
    // APK 节点不允许普通聊天通过 Codex CLI 创建外部子进程。
    disabled: ANDROID_NODE_POLICY.enabled
});
const runtimeBridgeClients = new Map();
const pendingDisplayAsrRequests = new Map();
const doubaoWebViewSettings = createDoubaoWebViewSettings({ config, broadcast: broadcastToControls,
    isControl: ws => controlClients.has(ws) });
const displayAsrLongQueue = createDisplayAsrLongQueue(config.get('asr.displayLongQueue'));
const asrLongQueueSettings = createDisplayAsrLongQueueSettings({ config, queue: displayAsrLongQueue,
    broadcast: broadcastToControls });
function getAsrLongQueueConfig() {
    return normalizeAsrLongQueueConfig(config.get('asr.displayLongQueue'));
}
// 同一控制/显示连接的新语音命令会取代旧命令，防止旧长播报在停止后继续下发。
const activeVoiceCommandTtsByClient = new WeakMap();
let pendingAsrRequestId = 0;
// 视觉请求只在服务端排队并转发，实际模型推理由显示端 NativeDisplay 完成。
const pendingDisplayVisionRequests = new Map();
let pendingVisionRequestId = 0;
const VISION_REQUEST_TIMEOUT_MS = 120000;

// Android可禁用外部TTS服务，但显示端回传音频的共享缓存仍需恢复已保存容量。
ttsAudioCache.configure(config.getTtsConfig().audioCacheMaxMiB);
// 对应.src/framework/tts-provider-configuration.md：默认聊天与内置代理共享上游账号槽位，配置不由单次请求决定。
const speechUpstream = createSpeechUpstreamController({
    getDoubaoConcurrency: () => config.getTtsProviderSettings().upstreamConcurrency['doubao-chat']
});
const chat2ApiSpeechService = createChat2ApiSpeechService({
    doubaoSpeechQueue: speechUpstream.forRoot(),
    qwenApiRateGate: speechUpstream.forRoot().qwenApiRateGate,
    qwenChatRateGate: speechUpstream.forRoot().qwenChatRateGate
});
const ttsProviderService = createTtsProviderService({
    getSettings: config.getTtsProviderSettings,
    registry: createProviderRegistry({
        chat2ApiSpeechService,
        systemGenerate: request => {
            return generateTtsWithFallback(request.text, request.voice, request.speed, request.preferredDisplayId,
                { systemRoute: true, volume: request.volume });
        }
    })
});
const ttsProviderWs = createTtsProviderWs({ config, service: ttsProviderService,
    onConfigChanged: () => speechUpstream.refresh(),
    isControl: ws => controlClients.has(ws),
    isDisplay: ws => [...displayClients.values()].some(display => display.ws === ws),
    broadcast: message => {
        broadcastToControls(message);
        for (const [id] of displayClients) sendToDisplay(id, message);
    } });
// 手动回复与控制端共用分句服务；每批捕获原声纹页配置，快选不会在半句中改变音色。
const manualChatTts = createManualChatTtsService({
    split: text => chat.splitIntoSentences(text).filter(sentence => !isPunctuationOnly(sentence)),
    strip: stripMarkdown,
    resolveOptions: context => {
        const options = resolveChatReplyTtsOptions(context, { getTemplateByName: chat.getTemplateByName });
        return ttsProviderService.snapshot(options);
    },
    scheduler: createTtsGenerationScheduler,
    generate: (text, displayId, options) => generateTtsWithFallback(text, undefined, undefined, displayId, options),
    toAudioUrl: reference => '/uploads/tts/' + path.basename(reference),
    send: sendToDisplay, capabilities: getDisplayCapabilities,
    broadcast: message => sendToDisplaysWithCapability('voicePlayback', message),
    suppressed: isRepairModeTtsSuppressed,
    onError: error => logError('TTS', '手动播放失败: ' + (error.code || 'tts_failed')
        + (Number.isInteger(error.manualTtsSegmentIndex) ? ` segment=${error.manualTtsSegmentIndex + 1}` : ''))
});
function playManualChatTts(data, ws, options) { return manualChatTts.play(data, { ws, ...options }); }

if (!ANDROID_NODE_POLICY.enabled) {
    tts.init(config.getTtsConfig());
}
const { WindowsTts, supportsWindowsTts } = require('../modules/tts/windows-tts');
const windowsTts = supportsWindowsTts(process, ANDROID_NODE_POLICY.enabled)
    ? new WindowsTts({ root: PROJECT_ROOT, changed: broadcastServerVoiceConfig }) : null;
function syncWindowsTts() {
    return windowsTts?.configure(isServerTtsEnabled(), config.getTtsConfig().serviceUrl);
}
// 热更新不等待模型下载。控制连接、日志及任务引擎完成同步初始化后再广播状态。
if (windowsTts) setImmediate(syncWindowsTts);
if (!ANDROID_NODE_POLICY.enabled && config.get('asr.serverEnabled', true) === true) {
    asr.init(config.get('asr', {}));
}
chat.init(config.get('chat', {}), {
    readChatImage: image => chatImageAssets.read(image),
    readChatAttachment: asset => chatAttachments.read(asset),
    onHistorySaved:()=>{
        const retained=new Set(chat.getHistory().map(message=>message.id));
        for(const [id,controller]of chatImageControllers)if(!retained.has(id)){controller.abort();chatImageControllers.delete(id);}
        chatMediaGc.historySaved();
    },
    onHistoryDeleted:()=>{
        const retained=new Set(chat.getHistory().map(message=>message.id));
        for(const [id,controller]of chatImageControllers)if(!retained.has(id)){controller.abort();chatImageControllers.delete(id);}
    },
    piRuntimeManager,
    codexRuntimeManager,
    offlineNodeMode: OFFLINE_NODE_MODE,
    localLlmBaseUrl: `${useHttps ? 'https' : 'http'}://127.0.0.1:${PORT}/v1`,
    localLlmHostnames: [getLocalIP()]
});
// 已保存Pi配置代表之前选择的能力，启动补齐依赖不阻塞媒体/配置等其它服务。
piProfileConfig.startup().catch(error => logError('Pi依赖', `启动准备失败：${error.message}`));
// 提醒必须复用统一 TTS 路由，确保 display 模式优先使用显示端并按策略回退。
reminder.init({ generateTTS: generateTtsWithFallback });
voiceCommand.init(config.get('voiceCommand', {}));
// 文本分页播放单独逐句合成，不能复用通用 TTS 的整段队列，避免播放定位标签丢失。
const textMediaTtsService = createTextMediaTtsService({
    generateTTS: (text) => generateTtsWithFallback(text, undefined, undefined, null, { businessType: BUSINESS_TYPES.TEXT_MEDIA }),
    sendToDisplay,
    logError,
    getDisplayCapabilities,
    getDisplayTtsConcurrency: (displayId) => getDisplayTtsConcurrency(
        displayClients.get(displayId)?.state?.cpuStatus
    ),
    // 文本 TTS 每个实际句子都要重新扫描全部可用语音设备，不能复用媒体开始时的选中列表。
    getVoicePlaybackDisplayIds: () => getOnlineVoicePlaybackDisplayIds()
});
// 加载指令分级路由配置
const savedRouting = config.get('voiceCommand.routing');
if (savedRouting) {
    voiceCommand.setCommandRouting(savedRouting);
}

const IGNORED_PATTERNS = [
    /^(the|a|an|is|are|was|were|it|this|that|so|um|uh|oh|ah|yeah|yes|no|ok|okay|hey|hi|hello)[.!?]?$/i,
    /^[a-z]{1,3}[.!?]?$/i,
    /^[\s\p{P}]+$/u,
    /^[\s.!?，。！？、]+$/
];

function hasValidContent(text) {
    const hasChinese = /[\u4e00-\u9fa5]/.test(text);
    const hasEnglish = /[a-zA-Z]/.test(text);
    const hasNumber = /[0-9]/.test(text);

    if (!hasChinese && !hasEnglish && !hasNumber) {
        return false;
    }

    // 文本中的连续字母数字组合可能是口述编号，例如“下H4。”或“选A12”。
    // ASR 也可能把数字写成中文；按完整连续片段检查长度，不从超长编号中截取短编号放行。
    // 此处只放行内容，后续语音路由仍接收原文；纯英文、纯数字和被空格分隔的编号沿用原过滤。
    const spokenCodes = text.match(/[A-Za-z0-9零〇一二三四五六七八九十两]+/gu) || [];
    const hasSpokenCode = spokenCodes.some(code => code.length >= 2 && code.length <= 12
        && /[A-Za-z]/u.test(code) && /[0-9零〇一二三四五六七八九十两]/u.test(code));
    if (hasSpokenCode) return true;

    if (config.get('asr.requireChinese', false) && !hasChinese) {
        log('\u8bed\u97f3', `\u5ffd\u7565\u975e\u4e2d\u6587\u8f93\u5165: "${text}"`);
        return false;
    }
    
    const trimmed = text.trim().toLowerCase();
    
    for (const pattern of IGNORED_PATTERNS) {
        if (pattern.test(trimmed)) {
            log('语音', `屏蔽无效输入: "${text}" 匹配规则: ${pattern}`);
            return false;
        }
    }
    
    const wordCount = trimmed.split(/\s+/).filter(w => w.length > 0).length;
    if (hasEnglish && !hasChinese && wordCount < 2) {
        const cleanWord = trimmed.replace(/[.!?，。！？]/g, '');
        if (cleanWord.length < 4) {
            log('语音', `屏蔽短输入: "${text}"`);
            return false;
        }
    }
    
    if (hasChinese) {
        const chineseChars = text.match(/[\u4e00-\u9fa5]/g) || [];
        if (chineseChars.length < 2) {
            log('语音', `屏蔽短中文输入: "${text}"`);
            return false;
        }
    }
    
    return true;
}

function normalizeAsrText(text) {
    return String(text || '').trim();
}

const androidSafUrl = process.env.AASC_ANDROID_SAF_URL?.trim() || '';
const androidSafToken = process.env.AASC_ANDROID_SAF_TOKEN?.trim() || '';
const mediaLibraryManager = new MediaLibraryManager({
    configPath: path.join(USER_CONFIG_DIR, 'media-libraries.json'),
    getQuarkCookie: () => config.get('media.quarkCookie', ''),
    // 任务媒体源按服务端保存的命名代理选择实时解析地址。
    getProxyUrl: (sourceId, proxyDefault) => getSourceProxyUrl(sourceId, proxyDefault),
    getPort: () => PORT,
    getLocalIP: getLocalIP,
    isHttps: () => useHttps,
    androidSafConfig: androidSafUrl && androidSafToken
        ? { url: androidSafUrl, token: androidSafToken }
        : null
});

const { createUserMediaService } = require('../modules/media/user-media-service');
const userMediaService = createUserMediaService({ root: path.join(USER_CONFIG_DIR, 'media-links') });
mediaLibraryManager.taskMediaProviders.register('aasc-user-media', {
    id: 'user-media', name: '用户文件', region: 'domestic', features: ['home', 'resolveLink', 'stream', 'download'],
    create: () => userMediaService.provider
});

// 显示端的 B 站目录映射已保存项目和发现快照；所有播放地址由服务端构造。
const { DISPLAY_BILIBILI_ID, createDisplayBilibiliSource } = require('../modules/media/display-bilibili-source');
const displayBilibiliSource = createDisplayBilibiliSource({
    getService: () => bilibiliListService,
    getFolders: () => config.get('media.shareFolders', {})?.bilibili || {},
    getDiscovery: () => discoveryBilibili
});
// 显示端只读媒体库以真实连接地址检查回环，不能通过转发头绕过。
app.use('/api/display-local', createDisplayLocalRouter({ mediaLibraryManager, bilibiliSource: displayBilibiliSource, isHttps: () => useHttps }));

// 统一解析命名代理；读取损坏配置时降级为不使用代理。
function getSourceProxyUrl(sourceId) {
    return resolveSourceProxyUrl({
        proxies: config.get('network.webProxies', []) || [],
        selections: config.get('media.providerProxy', {}) || {},
        sourceId
    });
}

// 代理设置服务集中校验、持久化并生成权威快照。
const webProxySettings = createWebProxySettings({
    get: (key, fallback) => config.get(key, fallback),
    set: (key, value) => config.set(key, value),
    listSources: () => [
        { id: 'bilibili', name: 'B 站视频', region: 'domestic' },
        { id: 'quark', name: '夸克分享', region: 'domestic' },
        ...mediaLibraryManager.listTaskMediaSources().map(source => ({
            id: source.id, name: source.name, region: source.region
        }))
    ]
});

function getWebProxyConfig() {
    return webProxySettings.snapshot();
}

const androidSafControl = createAndroidSafControl({ url: androidSafUrl, token: androidSafToken, mediaLibraryManager });

// 动态添加媒体库时只注册一次静态路由，避免子服务器被主控端重复配置后
// 在 Express 中不断叠加相同的路由处理器。
const registeredMediaRoutePrefixes = new Set();

function registerLocalMediaLibraryRoute(libraryId) {
    const library = mediaLibraryManager.getLibrary(libraryId);
    if (!library || !library.provider
        || typeof library.provider.getRoutePrefix !== 'function'
        || typeof library.provider.getBasePath !== 'function'
        || library.provider.isUploadsDir) {
        return false;
    }

    const routePrefix = library.provider.getRoutePrefix();
    if (registeredMediaRoutePrefixes.has(routePrefix)) {
        return true;
    }

    app.use(routePrefix, staticWithMhtmlMime(library.provider.getBasePath()));
    registeredMediaRoutePrefixes.add(routePrefix);
    log('媒体库', `动态添加静态路由: ${routePrefix} -> ${library.provider.getBasePath()}`);
    return true;
}

const aascRemoteMediaLibraryHandlers = createRemoteMediaLibraryHandlers({
    mediaLibraryManager,
    registerLocalRoutes: library => registerLocalMediaLibraryRoute(library?.id || library?.config?.id),
    buildPlaylist: payload => playlistManager.buildFromLibrary(payload.id, payload.path || '/', {
        recursive: payload.recursive,
        mode: payload.mode,
        sortBy: payload.sortBy,
        direction: payload.direction,
        mediaTypes: payload.mediaTypes
    })
});

const { PlaylistManager } = require('../../web-mediacenter/modules/media/playlist-app-service');
const playlistManager = new PlaylistManager(mediaLibraryManager);
// 显示端只读库批量播放共用本机访问边界与活动源白名单，固定单层顺序、不循环。
const handleDisplayPlaylistRequest = createDisplayPlaylistRequestHandler({
    getLibraries: () => listDisplayLibraries(mediaLibraryManager, { includeBilibili: true }),
    getVoiceRoute: displayId => buildTextVoiceRoute(displayId, [displayId]),
    setDisplayRoute: (displayId, route) => textMediaTtsService.setDisplayRoute(displayId, route),
    buildPlaylist: (libraryId, dirPath) => libraryId === DISPLAY_BILIBILI_ID ? displayBilibiliSource.playlist(dirPath) : playlistManager.buildFromLibrary(libraryId, dirPath, {
        recursive: false, mode: 'sequence', sortBy: 'name', direction: 'asc',
        mediaTypes: ['image', 'video', 'audio', 'text']
    }),
    getDisplayData: displayId => displayClients.get(displayId),
    persist: persistDisplayState,
    sendToDisplay
});


const subServerManager = new SubServerManager();
const AASC_MAIN_NODE_ID = 'main-server';
const AASC_HEARTBEAT_TIMEOUT_MS = 90000;
const AASC_ROLE = ['main', 'subserver'].includes(config.get('aasc.role', 'main'))
    ? config.get('aasc.role', 'main')
    : 'main';
const aascServerRegistry = new AascServerRegistry({
    heartbeatTimeoutMs: AASC_HEARTBEAT_TIMEOUT_MS
});
const aascMediaIndexService = new AascMediaIndexService({
    mediaLibraryManager,
    getNode: () => ({
        nodeId: AASC_ROLE === 'subserver' ? ensureAascNodeId() : AASC_MAIN_NODE_ID,
        name: AASC_ROLE === 'subserver'
            ? (config.get('aasc.nodeName', '') || '子服务器')
            : '主服务器',
        url: `${useHttps ? 'https' : 'http'}://${getLocalIP()}:${PORT}`
    }),
    getRemoteNodes: () => aascServerRegistry.getAll(),
    requestRemoteIndex: (node, requestedPath, timeoutMs) => aascServerRegistry.request(
        node.nodeId,
        'media.index.local',
        { path: requestedPath },
        timeoutMs
    ),
    getRemoteMediaProxyUrl: (node, libraryId, filePath) => {
        const origin = `${useHttps ? 'https' : 'http'}://${getLocalIP()}:${PORT}`;
        return `${origin}${buildRemoteMediaProxyPath(node.nodeId, libraryId, filePath)}`;
    }
});
const { QuarkDirectoryDownloads, serveQuarkDirectoryDownload } = require('../modules/media/quark-directory-downloads');
const quarkDirectoryDownloads = new QuarkDirectoryDownloads({
    indexPath: path.join(USER_CONFIG_DIR, 'quark-directory-downloads.json'),
    getTarget(id, writable = false) {
        const target = mediaLibraryManager.getLibrary(id);
        if (!target || target.config.type !== 'local' || (writable && target.config.readonly) || !target.provider.basePath) throw new Error('请选择主服务器上的可写本地媒体库');
        return target.provider;
    },
    async list(source, dir) {
        if (source.nodeId === AASC_MAIN_NODE_ID) {
            const library = mediaLibraryManager.getLibrary(source.libraryId);
            if (!library || library.config.type !== 'quark') throw new Error('夸克媒体库不存在');
            return mediaLibraryManager.list(source.libraryId, dir);
        }
        const result = await requestRemoteMediaLibrary({ registry: aascServerRegistry, nodeId: source.nodeId, command: 'media.library.list', payload: { id: source.libraryId, path: dir } });
        return result.items || [];
    },
    async open(source, filePath) {
        if (source.nodeId === AASC_MAIN_NODE_ID) return (await mediaLibraryManager.getLibrary(source.libraryId).provider.getDownloadStream(filePath)).stream;
        const node = getRemoteMediaNode(source.nodeId);
        const target = new URL(`/api/media-libraries/${encodeURIComponent(source.libraryId)}/proxy/${encodeRemoteMediaPath(filePath)}?download=1`, `${node.url}/`);
        const response = await requestRemoteHttp(node, target);
        if (response.statusCode !== 200) { response.resume(); throw new Error(`子服务器下载失败 (${response.statusCode})`); }
        return response;
    },
    notify: job => broadcastToControls({ type: 'quarkDirectoryDownload', ...job })
});

// 列表接口与媒体索引共用同一套条目状态规则，避免两处口径不一致。
async function attachQuarkItemDownloaded(source, items) {
    for (const item of Array.isArray(items) ? items : []) {
        try {
            if (item.type === 'folder') {
                item.downloaded = Boolean(await quarkDirectoryDownloads.lookupDirectory(source, item.path));
                const count = quarkDirectoryDownloads.countDirectory(source, item.path);
                if (count > 0) item.downloadedCount = count;
            } else {
                item.downloaded = Boolean(await quarkDirectoryDownloads.lookup(source, item.path));
            }
        } catch { item.downloaded = false; }
    }
}

// 为媒体索引中的夸克库附加“已下载”状态，供分享卡片和文件/文件夹卡片直接渲染。
async function attachQuarkDownloadedState(index) {
    const libraries = [...(index?.libraries || []), ...(index?.sources || []).flatMap(source => source?.libraries || [])];
    for (const library of libraries) {
        if (library?.type !== 'quark') continue;
        const source = { nodeId: library.ownerNodeId || AASC_MAIN_NODE_ID, libraryId: library.id };
        try { library.downloaded = Boolean(await quarkDirectoryDownloads.lookupDirectory(source, '/')); } catch { library.downloaded = false; }
        await attachQuarkItemDownloaded(source, library.items);
    }
}

const aascTaskRouter = new AascTaskRouter({
    getDisplays: () => Array.from(displayClients.entries()).map(([id, data]) => ({
        id,
        online: data.ws?.readyState === WebSocket.OPEN,
        capabilities: data.state?.capabilities || DEFAULT_CAPABILITIES
    })),
    getCurrentServer: () => ({ nodeId: AASC_MAIN_NODE_ID })
});

const subServerConfig = config.get('subServers');
if (AASC_ROLE === 'main' && subServerConfig) {
    subServerManager.loadFromConfig(subServerConfig);
    subServerManager.startHealthCheck();
}

function getSubServerCapabilities() {
    if (ANDROID_NODE_POLICY.enabled) {
        return { ...ANDROID_NODE_POLICY.capabilities, ...androidSafControl.capabilities() };
    }
    return {
        ...androidSafControl.capabilities(),
        mediaLibrary: true,
        displayGateway: true,
        taskRuntime: true,
        hotUpdate: true
    };
}

function getAascServerSnapshots() {
    // 主服务器本身属于当前进程，读取目录时刷新它的心跳，避免主服务在
    // 长时间没有外部请求心跳时被误判为离线。旧 SubServerManager 配置不再
    // 注入 AASC 节点目录，避免主服务器继续主动访问子服务器地址。
    if (AASC_ROLE === 'main') {
        aascServerRegistry.heartbeat(AASC_MAIN_NODE_ID, { runtime: getAascRuntime() });
    }
    return aascServerRegistry.getAll();
}

function getAascRuntime() {
    return {
        displayCount: displayClients.size,
        controlCount: controlClients.size,
        libraryCount: mediaLibraryManager.listLibraries().length
    };
}

function registerMainAascServer(localIP, protocol) {
    return aascServerRegistry.register({
        nodeId: AASC_MAIN_NODE_ID,
        name: '主服务器',
        url: `${protocol}://${localIP}:${PORT}`,
        version: process.env.AASC_SERVER_VERSION || 'unknown',
        capabilities: {
            ...androidSafControl.capabilities(),
            nodeRegistry: true,
            mediaLibrary: true,
            displayGateway: true
        },
        metadata: {
            role: 'main-server',
            protocol,
            platform: process.platform,
            arch: process.arch,
            versions: getRuntimeVersionInfo({
                projectRoot: PROJECT_ROOT,
                codeRoot: CODE_ROOT,
                nodeModulesRoot: NODE_MODULES_ROOT,
                serverVersion: process.env.AASC_SERVER_VERSION,
                displayVersion: getDisplayVersion()
            })
        },
        runtime: getAascRuntime()
    });
}

function ensureAascNodeId() {
    const configuredNodeId = String(config.get('aasc.nodeId', '') || '').trim();
    if (configuredNodeId) {
        return configuredNodeId.slice(0, 128);
    }

    const nodeId = `subserver-${generateId()}`;
    config.set('aasc.nodeId', nodeId);
    return nodeId;
}

/**
 * 子服务器收到主服务器请求后的白名单处理器。
 *
 * 媒体索引直接在本地生成；更新和重启只返回“已接受”，实际动作交给受管启动器。
 * APK与Termux均从已配置主服务器取普通包，WebSocket会话进程不承担安装和生命周期管理。
 */
async function handleSubServerNodeRequest(request) {
    const handlers = new Map([
        ...aascRemoteMediaLibraryHandlers,
        ...androidSafControl.handlers,
        ['media.index.local', async payload => aascMediaIndexService.buildLocalIndex(payload.path || '/')],
        ['task.execute', async payload => executeSubServerTask(payload)],
        ['server.update', async payload => requestManagedUpdate({
            payload,
            mainServerUrl: config.get('aasc.mainServerUrl', 'https://192.168.1.39:8081'),
            send: typeof process.send === 'function' ? process.send.bind(process) : null,
            healthUrl: `${useHttps ? 'https' : 'http'}://127.0.0.1:${PORT}`
        })],
        ['server.restart', async () => requestSubServerRestart()]
    ]);
    const handler = handlers.get(request.type);
    if (!handler) {
        throw new Error(`不支持的子服务器请求: ${request.type}`);
    }
    return handler(request.payload || {});
}

async function executeSubServerTask(payload = {}) {
    if (ANDROID_NODE_POLICY.enabled) {
        throw createAndroidCapabilityUnavailableError('taskRuntime');
    }
    if (!taskManager) {
        throw new Error('子服务器任务引擎尚未初始化');
    }
    const submitted = await taskManager.submit({
        ...payload,
        target: 'server',
        routing: 'server'
    });
    return taskManager.runInstance(submitted.taskName, submitted.instanceId);
}

function requestSubServerRestart() {
    setTimeout(() => {
        if (typeof process.send === 'function') {
            try {
                process.send({ type: 'restartRequested' });
                return;
            } catch (error) {
                logError('AASC', `通知启动器重启子服务器失败: ${error.message}`);
            }
        }
        process.kill(process.pid, 'SIGTERM');
    }, 100);
    return { accepted: true, command: 'server.restart' };
}

async function updateAllAascSubservers(options = {}) {
    const force = options.force === true;
    const updatePayload = force ? { force: true } : {};
    const candidates = aascServerRegistry.getAll().filter(server => (
        server.nodeId !== AASC_MAIN_NODE_ID
        && server.status === 'online'
        && server.connected === true
        && aascServerRegistry.getConnection(server.nodeId)
    ));
    if (candidates.length > 0) {
        await serverReleaseService.getManifest();
    }
    const results = await Promise.all(candidates.map(async server => {
        try {
            const response = await aascServerRegistry.request(server.nodeId, 'server.update', updatePayload);
            const accepted = response?.accepted !== false;
            return {
                nodeId: server.nodeId,
                name: server.name,
                status: accepted ? 'accepted' : 'rejected',
                accepted,
                message: response?.message || (accepted ? '更新已下发' : '子服务器未接受更新'),
                response: response || {}
            };
        } catch (error) {
            return {
                nodeId: server.nodeId,
                name: server.name,
                status: 'failed',
                accepted: false,
                message: error.message
            };
        }
    }));
    const accepted = results.filter(result => result.accepted).length;
    const summary = {
        total: results.length,
        accepted,
        failed: results.length - accepted,
        results
    };
    if (force) {
        summary.forced = true;
    }
    return summary;
}

function startAascNodeConnector(localIP, protocol) {
    if (AASC_ROLE !== 'subserver') {
        return null;
    }

    const configuredAdvertisedUrl = String(config.get('aasc.advertisedUrl', '') || '').trim();
    const connector = new AascNodeConnector({
        mainServerUrl: config.get('aasc.mainServerUrl', 'https://192.168.1.39:8081'),
        nodeId: ensureAascNodeId(),
        nodeName: config.get('aasc.nodeName', '') || `子服务器-${localIP}`,
        advertisedUrl: configuredAdvertisedUrl || `${protocol}://${localIP}:${PORT}`,
        getAdvertisedUrl: () => configuredAdvertisedUrl || `${protocol}://${getLocalIP()}:${PORT}`,
        version: process.env.AASC_SERVER_VERSION || 'unknown',
        capabilities: {
            ...getSubServerCapabilities()
        },
        getMetadata: () => ({
            role: 'subserver',
            platform: process.platform,
            arch: process.arch,
            versions: getRuntimeVersionInfo({
                projectRoot: PROJECT_ROOT,
                codeRoot: CODE_ROOT,
                nodeModulesRoot: NODE_MODULES_ROOT,
                serverVersion: process.env.AASC_SERVER_VERSION,
                displayVersion: getDisplayVersion()
            })
        }),
        heartbeatIntervalMs: config.get('aasc.heartbeatIntervalMs', 30000),
        reconnectMinMs: config.get('aasc.reconnectMinMs', 1000),
        reconnectMaxMs: config.get('aasc.reconnectMaxMs', 30000),
        onRequest: handleSubServerNodeRequest,
        getRuntime: getAascRuntime,
        onStateChange: state => log('AASC', `子服务器主连接状态: ${state.state}`),
        onError: error => logError('AASC', `子服务器主连接失败: ${error.message}`)
    });
    connector.start();
    log('AASC', `子服务器主动连接主服务器: ${config.get('aasc.mainServerUrl', 'https://192.168.1.39:8081')}/server`);
    return connector;
}

async function applyPendingDataRepairBeforeListen() {
    const pendingPath = path.join(PROJECT_ROOT, 'data-repair', 'pending-repair.json');
    if (!fs.existsSync(pendingPath)) return;

    let chat2apiRuntime = null;
    try {
        chat2apiRuntime = createChat2ApiRuntime({
            rootDir: path.join(USER_CONFIG_DIR, 'chat2api'),
            projectRoot: PROJECT_ROOT,
            host: '127.0.0.1',
            port: 8080
        });
        const chat2apiRoot = chat2apiRuntime.dataStore.rootDir;
        const managedFiles = [
            path.join(PROJECT_ROOT, 'config', 'config.json'),
            path.join(USER_CONFIG_DIR, 'userconfig.json'),
            ...[
                'config.json',
                'providers.json',
                'accounts.json',
                'api-keys.json',
                'model-mappings.json',
                'responses-sessions.json'
            ].map((fileName) => path.join(chat2apiRoot, fileName))
        ];
        const runner = createDataRepairRunner({
            projectRoot: PROJECT_ROOT,
            services: {
                config,
                chat2api: chat2apiRuntime.managementService
            },
            managedFiles,
            logger: console,
            onApplied: () => {
                // 修复发生在监听前，此时还没有控制端连接；服务对象本身已完成内存刷新。
                log('数据修复', '启动前数据修复已提交');
            }
        });
        const result = await runner.applyPendingRepair();
        if (result.status !== 'not-found') {
            log('数据修复', `启动前修复结果: ${result.status}${result.repairId ? ` (${result.repairId})` : ''}`);
        }
    } catch (error) {
        logError('数据修复', `启动前数据修复未执行: ${error.message}`);
    } finally {
        if (chat2apiRuntime) {
            try {
                await chat2apiRuntime.stop();
            } catch (error) {
                logError('数据修复', `释放临时 Chat2API 服务失败: ${error.message}`);
            }
        }
    }
}

applyPendingDataRepairBeforeListen().finally(() => mediaLibraryManager.init()).then(() => {
    log('媒体库', '媒体库初始化完成');
    
    const localRoutes = mediaLibraryManager.getLocalLibraryRoutes();
    localRoutes.forEach(route => {
        registerLocalMediaLibraryRoute(route.id);
    });
    
    startServer();
}).catch(err => {
    logError('媒体库', `初始化失败: ${err.message}`);
    startServer();
});

async function startServer() {
    // 服务端自重启：新进程延迟监听，避免与旧进程端口冲突（AASC_RELOAD_DELAY 毫秒）
    const reloadDelay = parseInt(process.env.AASC_RELOAD_DELAY || '0', 10);
    if (reloadDelay > 0) {
        await new Promise(r => setTimeout(r, reloadDelay));
    }

    await androidSafControl.initialize();
    const localIP = getLocalIP();
    const protocol = useHttps ? 'https' : 'http';

    updateVoiceDisplayConfig(localIP, PORT, protocol);

    // 先恢复独立 Agent 后端，再开始监听控制端，避免首个 roleList 请求看到短暂的离线状态。
    await aiRoles.restoreAll();

    server.listen(PORT, '0.0.0.0', async () => {
        if (AASC_ROLE === 'main') {
            registerMainAascServer(localIP, protocol);
        }
        log('系统', '媒体中心服务器已启动');
        log('系统', `控制端地址: ${protocol}://${localIP}:${PORT}/control`);
        log('系统', `显示端地址: ${protocol}://${localIP}:${PORT}/display`);
        if (useHttps) {
            log('系统', 'HTTPS 已启用，支持麦克风等安全特性');
        } else {
            log('系统', 'HTTP 模式，麦克风功能需要 HTTPS 或 localhost');
        }

        // 启动器通过 serverReady 重置异常重启计数，避免一次成功启动后继承旧的崩溃次数。
        if (typeof process.send === 'function') {
            try {
                process.send({ type: 'serverReady' });
            } catch (error) {
                logError('系统', `通知启动器服务器已就绪失败: ${error.message}`);
            }
        }

        tui.setHeader(protocol, localIP, PORT);

        timeListener.start();
        reminder.start(displayClients, sendToDisplay);
        voiceCommand.setClients(displayClients, sendToDisplay, broadcastToControls);
        voiceCommand.setTtsRouter({
            speak: async ({ displayId, text, action, extra }) => {
                sendToDisplay(displayId, { type: 'voiceCommand', action, text, ...extra });
                await sendVoiceCommandTtsSentences(text, displayId);
                return true;
            }
        });
        voiceCommand.setMediaLibrary(mediaLibraryManager);
        voiceCommand.setMuteFunctions(muteAllDisplays, unmuteAllDisplays);

        // 初始化指令模式状态
        const initialCommandMode = config.get('voiceCommand.commandMode', true);
        const session = chat.getSession();
        if (session.commandMode !== initialCommandMode) {
            session.commandMode = initialCommandMode;
            chat.setSession(session);
        }

        try {
            wsServer = new WSViewBindServer();
            wsServer.setCallbacks({
                onDisplayConnect: (displayId, clientIP, ws) => {
                    log('WS', `显示端连接: ${displayId} (${clientIP})`);
                },
                onDisplayDisconnect: (displayId) => {
                    log('WS', `显示端断开: ${displayId}`);
                    if (taskManager) {
                        taskManager.handleDisplayDisconnect(displayId);
                    }
                },
                onControlConnect: (ws) => {
                    log('WS', '控制端连接');
                },
                onControlDisconnect: (ws) => {
                    log('WS', '控制端断开');
                }
            });

            // 注册显示端消息 handler // 委托给现有的 handleDisplayMessageFallback
            registerTextMediaDisplayHandlers({
                wsServer,
                // GPU运行状态复用同一显示端消息注册器，保证新版消息能够进入权威状态分支。
                displayTypes: ['backgroundMediaStatus', 'chatAction', 'setChatTtsSelection', 'getChatTtsConfig', 'getTtsProviderVoices', 'previewTtsVoice', 'getChatModelTierConfig', 'setChatModelTierSelection', 'cancelChatImage', 'setDisplayVoiceListeningConfig', 'setControlThemeConfig', 'setDisplayBackgroundGlowConfig', 'setDisplayTtsBackgroundOpacityConfig', 'canvasSize', 'browserInfo', 'voiceInput', 'voiceStatus', 'voiceCaptureStatus', 'audioInputDevices', 'audioOutputDevices', 'audioOutputStatus', 'voiceConversationTtsFinished', 'voiceTtsPlaybackFinished', 'mediaNameTts', 'textInputAnnouncement', 'voiceVadNoiseResult', 'displayRecordingStatus', 'displayRecordingChunk', 'displayRecordingResult', 'displayCameraDevices', 'displayCameraStatus', 'displayCameraFrame', 'displayCameraResult', 'capabilities', 'cpuStatus', 'commandAck', 'videoProgress', 'audioProgress', 'playlistProgress', 'playlistNeedNext', 'playlistCacheStatus', 'displayPlaylistRequest', 'displayPlaylistCancel', 'displayQuickControl', 'tempMediaInfo', 'htmlProgress', 'controlScreenshot', 'sleepStateReport', 'playStateReport', 'textProgress', 'getChatContextUsage', 'chatMessage', 'displayChatVisibility', 'gameMove', 'gameView', 'gameRecover', 'mmdVisibilityRequest', 'tts'],
                handleDisplayMessage: handleDisplayMessageFallback
            }, textMediaTtsService);
            wsServer.registerHandler('gpuInferenceStatus', (data, ctx) => handleDisplayMessageFallback(ctx.displayId, data, ctx.ws));

            // audioChunk handler：显示端→服务端的音频流识别 // 分片累积后调 asr.recognize
            const audioChunkSessions = new Map();
            wsServer.registerHandler('audioChunk', async (data, ctx) => {
                const { requestId, chunk, isLast, sampleRate } = data;
                if (!requestId || !chunk) return;
                if (globalRecordingPaused) {
                    log('语音', '全局录音已暂停，忽略新的音频流请求');
                    return;
                }
                if (!isServerAsrEnabled()) {
                    log('语音', '服务器 ASR 已关闭，忽略音频流请求');
                    return;
                }

                let session = audioChunkSessions.get(requestId);
                if (!session) {
                    const timer = setTimeout(() => {
                        audioChunkSessions.delete(requestId);
                        log('语音', `显示端音频流超时: ${requestId}`);
                    }, 30000);
                    session = { chunks: [], timer, lastSeen: Date.now() };
                    audioChunkSessions.set(requestId, session);
                }
                session.lastSeen = Date.now();
                session.chunks.push(Buffer.from(chunk, 'base64'));

                if (isLast) {
                    clearTimeout(session.timer);
                    audioChunkSessions.delete(requestId);
                    const fullBuffer = Buffer.concat(session.chunks);
                    try {
                        const text = await asr.recognize(fullBuffer);
                        if (globalRecordingPaused) {
                            log('语音', `全局录音暂停，丢弃在途 ASR 结果: ${requestId}`);
                            return;
                        }
                        if (text) {
                            if (shouldIgnoreVoiceInputDuringTts()) {
                                return;
                            }
                            const passwordInput = isRepairModePasswordInput(ctx.displayId);
                            if (!passwordInput) {
                                broadcastToControls({
                                    type: 'voiceInput',
                                    text,
                                    displayId: ctx.displayId,
                                    isFinal: true
                                });
                            }
                            if (await handleRepairModeDisplayInput(ctx.displayId, text)) return;
                            const conversation = handleDisplayConversationInput(ctx.displayId, text);
                            const conversationActive = ['activeGroup', 'activePrivate'].includes(conversation.state?.state);
                            const oneShotGroup = conversation.event?.oneShotGroup === true;
                            const temporaryConversationActive = conversation.state?.windowType === 'temporary';
                            log('语音', `voiceCommand门控 displayId=${ctx.displayId} state=${conversation.state?.state || 'unknown'} accepted=${conversation.accepted} event=${conversation.event?.type || 'none'} conversationActive=${conversationActive} oneShotGroup=${oneShotGroup} text=${JSON.stringify(text)}`);
                            if (conversation.accepted && conversation.event?.type === 'input') {
                                handleControlMessageFallback({
                                    type: 'voiceCommand',
                                    text,
                                    displayId: ctx.displayId,
                                    conversationActive,
                                    oneShotGroup,
                                    temporaryConversation: temporaryConversationActive,
                                    temporaryConversationId: temporaryConversationActive
                                        ? temporaryConversation.id
                                        : null
                                }, ctx.ws);
                            }
                        }
                    } catch (err) {
                        logError('语音', `显示端音频识别失败: ${err.message}`);
                    }
                }
            });

            // 注册控制端消息 handler // 委托给现有的 handleControlMessageFallback
            const controlTypes = [
                'voiceCommand', 'confirmVoiceCommand', 'getSearchHistory', 'clearSearchHistory',
                'deleteSearchHistory', 'getAssistantConfig', 'setAssistantConfig', 'timeAnnounce',
                'getReminders', 'getChatContextUsage', 'chatHistory', 'clearChatHistory', 'getChatSession', 'setChatSession',
                'getChatCommands', 'setChatCommands', 'mute', 'unmute', 'todayReminders',
                'tomorrowReminders', 'mediaBatch', 'tts', 'getState', 'media', 'control', 'chat',
                'chatMessage', 'executeCommands', 'switchProfile',
                'getChatProfilesConfig', 'chatProfilesSave', 'chatProfileSwitch',
                'getChatModelTierConfig', 'setChatModelTierSelection', 'cancelChatImage',
                'getCommandRouting', 'updateCommandRouting', 'getBuiltinVoiceCommands',
                'updateDisplayVersionConfig',
                'setDisplayVoiceListeningConfig', 'setDisplayStatusBarConfig', 'setTtsAudioCacheConfig',
                'setTtsProviderConfig', 'getTtsProviderVoices',
                'setDisplayBackgroundGlowConfig',
                'setDisplayTtsBackgroundOpacityConfig', 'setServerPortConfig',
                'getConversationConfirmationConfig', 'setConversationConfirmationConfig',
                'getVoiceConversationConfig', 'setVoiceConversationConfig',
                'getAsrLongQueueConfig', 'setAsrLongQueueConfig',
                'getGpuInferenceConfig', 'setGpuInferenceConfig',
                'getServerLlmConfig', 'setServerLlmConfig',
                'getChat2ApiRemoteLoginConfig', 'setChat2ApiRemoteLoginConfig',
                'getTemporaryConversation', 'clearTemporaryConversation',
                'startTemporaryConversation',
                'setVoiceVad', 'detectVoiceNoise', 'setVoiceRecordingMode', 'setVoiceCaptureConfig', 'requestAudioInputDevices', 'setAudioOutputConfig', 'requestAudioOutputDevices', 'requestDisplayRecording', 'stopDisplayRecording',
                'listDisplayCameras', 'requestDisplayCamera', 'stopDisplayCamera',
                'setGlobalRecordingPause',
                'playlistRequest', 'playlistUrlRequest', 'playlistControl', 'bilibiliCollectionGet', 'bilibiliListGet', 'bilibiliListAdd', 'bilibiliListRemove', 'shareFoldersGet', 'shareFolderCreate', 'shareFolderMove', 'shareFolderDelete', 'quarkCookieSet', 'bilibiliCookieSet', 'gameDemoStart', 'gameDemoStop',
                'getWebProxyConfig', 'setWebProxyList', 'setProviderProxy',
                'taskMediaCollectionsGet', 'taskMediaFolderCreate', 'taskMediaFolderDelete', 'taskMediaAdd', 'taskMediaMove', 'taskMediaRemove'
            ];
            for (const type of controlTypes) {
                wsServer.registerHandler(type, async (data, ctx) => {
                    await handleControlMessageFallback(data, ctx.ws);
                });
            }

            // 角色管理消息单独注册，避免通用控制消息回退分支缺失时静默丢弃。
            registerAiRoleHandlers(wsServer, { aiRoles, broadcastToControls });

            // 聊天式日志系统：ViewBind 绑定 // 节流推送日志到控制端
            const logViewBind = new (require('../../../core/viewbind/ViewBind'))({
                entries: logBuffer.buffer,
                filter: { levels: [], devices: [] },
                sessions: []
            });
            let logThrottleTimer = null;
            logViewBind.bind(() => {
                if (logThrottleTimer) return;
                logThrottleTimer = setTimeout(() => {
                    logThrottleTimer = null;
                    const tail = logViewBind.data.entries.slice(-50);
                    broadcastToControls({ type: 'logUpdate', entries: tail });
                }, 200);
            });
            logBuffer.onLogEntry((entry) => {
                const filter = logViewBind.data.filter;
                if (filter.levels.length > 0 && !filter.levels.includes(entry.level)) return;
                if (filter.devices.length > 0 && !filter.devices.includes(entry.device)) return;
                logViewBind.data = {
                    ...logViewBind.data,
                    entries: [...logViewBind.data.entries, entry]
                };
            });

            // 日志订阅 handler // 单聊/群聊/级别过滤
            wsServer.registerHandler('subscribeLog', (data, ctx) => {
                const { targetId, scope } = data;
                if (!targetId) return;
                const sessions = logViewBind.data.sessions;
                sessions.push({ sessionId: `${targetId}-${Date.now()}`, targetId, scope: scope || 'single' });
                logViewBind.data = { ...logViewBind.data, sessions };
            });
            wsServer.registerHandler('unsubscribeLog', (data, ctx) => {
                const { targetId } = data;
                if (!targetId) return;
                logViewBind.data = {
                    ...logViewBind.data,
                    sessions: logViewBind.data.sessions.filter(s => s.targetId !== targetId)
                };
            });
            wsServer.registerHandler('setLogLevel', (data, ctx) => {
                const { levels } = data;
                if (!Array.isArray(levels)) return;
                logViewBind.data = { ...logViewBind.data, filter: { ...logViewBind.data.filter, levels } };
            });

            // 日志上报控制 handler
            wsServer.registerHandler('setLogReport', (data, ctx) => {
                const { targetType, targetId, config: reportConfig } = data;
                if (!targetType || !reportConfig || typeof reportConfig.enabled !== 'boolean') return;
                const level = ['error', 'warn', 'info', 'debug'].includes(reportConfig.level) ? reportConfig.level : 'error';
                if (targetType === 'display') {
                    if (targetId === 'all') {
                        logReportStore.display = { enabled: reportConfig.enabled, level };
                        config.set('logReportDisplay', logReportStore.display);
                        sendLogReportConfigToAllDisplays();
                    } else {
                        logReportStore.displayOverrides.set(targetId, { enabled: reportConfig.enabled, level });
                        sendLogReportConfigToDisplay(targetId, { enabled: reportConfig.enabled, level });
                    }
                    // 广播给所有控制端更新UI
                    broadcastToControls({ type: 'logReportConfig', target: 'display', enabled: reportConfig.enabled, level });
                } else if (targetType === 'control') {
                    logReportStore.control = { enabled: reportConfig.enabled, level };
                    config.set('logReportControl', logReportStore.control);
                }
                ctx.ws.send(JSON.stringify({
                    type: 'logReportConfigApplied',
                    targetType,
                    targetId: targetId || 'all',
                    config: { enabled: reportConfig.enabled, level }
                }));
            });
            wsServer.registerHandler('setLogBlocklist', (data, ctx) => {
                const list = Array.isArray(data.categories) ? data.categories : [];
                logBlocklist = list;
                config.set('logBlocklist', list);
                ctx.ws.send(JSON.stringify({
                    type: 'logBlocklistApplied',
                    categories: list
                }));
            });
            wsServer.registerHandler('clientLog', (data, ctx) => {
                const { level, category, message, deviceType, deviceId, timestamp } = data;
                if (!level || !message) return;
                const device = deviceType === 'display' ? (deviceId || 'unknown-display') : 'control';
                logBuffer.add(category || '系统', message, {
                    level: level,
                    device: device,
                    source: deviceType || 'unknown',
                    targetId: deviceId || null
                });
            });

            log('WS', 'ViewBind WS 系统初始化完成');
            bindRuntimeBridgeTransports();

            // 初始化远程任务引擎
            taskManager = new TaskManager({
                saveUserMedia: data => userMediaService.save(data),
                chat2apiRuntimeFactory: options => {
                    const upstream = speechUpstream.forRoot(options.dataStore?.rootDir || options.rootDir);
                    const runtime = createChat2ApiRuntime({ ...options,
                        doubaoSpeechQueue: upstream,
                        qwenApiRateGate: upstream.qwenApiRateGate,
                        qwenChatRateGate: upstream.qwenChatRateGate,
                        getDoubaoWebViewSettings: doubaoWebViewSettings.get });
                    const start = runtime.start.bind(runtime);
                    const stop = runtime.stop.bind(runtime);
                    runtime.start = async () => {
                        await start();
                        await broadcastChatModelTierAvailability();
                    };
                    runtime.stop = async () => {
                        try { await stop(); }
                        finally {
                            runningChat2ApiRuntimes.delete(runtime);
                            await broadcastChatModelTierAvailability();
                        }
                    };
                    runningChat2ApiRuntimes.add(runtime);
                    return runtime;
                },
                taskCodeCatalog,
                registerMediaProvider: (owner, definition) => {
                    const unregister = mediaLibraryManager.taskMediaProviders.register(owner, definition);
                    broadcastToControls({ type: 'taskMediaSources', providers: mediaLibraryManager.listTaskMediaSources() });
                    if (definition.region === 'private') broadcastToControls(webProxySettings.snapshot());
                    return () => { unregister(); mediaLibraryManager.virtualTaskLibraries.delete(`task-auto:${definition.id}`); broadcastToControls({ type: 'taskMediaSources', providers: mediaLibraryManager.listTaskMediaSources() }); };
                },
                maxInstances: 50,
                ensureTaskDependencies: (ids, onProgress) => taskDependencyManager.ensure(ids, onProgress),
                chatService: chat,
                serverExecutionDisabled: ANDROID_NODE_POLICY.enabled,
                serverExecutionError: 'Android APK 节点不支持需要创建子进程的服务端任务',
                resolveTaskRoute: (task) => aascTaskRouter.resolve(task),
                // tts.server 只切换通用 HTTP 客户端的运行时地址，不改变服务器 TTS 开关。
                startWindowsTtsTask: windowsTts ? port => windowsTts.startTask(port) : null,
                getTtsServiceUrl: () => tts.getConfig().serviceUrl,
                setTtsServiceUrl: (serviceUrl) => tts.init({ serviceUrl }),
                llmGatewayService,
                llmHttpHandlers: {
                    models: (request, response) => {
                        try {
                            return response.json(llmGatewayService.createModelsResponse());
                        } catch (error) {
                            return sendLlmHttpError(response, error);
                        }
                    },
                    request: (request, response, protocol) => handleLlmHttpRequest({
                        body: request.body,
                        headers: request.headers
                    }, response, protocol)
                }
            });
            taskManager.setGenerateTts((text, voice, speed) => generateTtsWithFallback(text, voice, speed));
            registerTaskHandlers(wsServer, taskManager,
                (msg) => broadcastToControls(msg),
                (displayId, msg) => sendToDisplay(displayId, msg)
            );
            taskManager.setSendToDisplay((displayId, msg) => sendToDisplay(displayId, msg));
            taskManager.setBroadcastToDisplays((msg, options) => {
              for (const [id] of displayClients) sendToDisplay(id, msg, options);
            });
            await taskManager.init();
            log('任务引擎', '远程任务系统已初始化');

            // 语音搜索复用任务引擎的单次内置任务；搜索任务只返回结果，播报、频道和历史仍由语音层处理。
            voiceCommand.setSearchRunner(async (query) => {
                const taskResponse = await taskManager.runBuiltinOnce('search.web', { query });
                return taskResponse?.data || taskResponse;
            });
            await taskManager.restoreAutoStartServices();
            if (OFFLINE_NODE_MODE) {
                try {
                    const seedPath = path.join(CODE_ROOT, 'src/apps/server/boot/offline-task-seeds.json');
                    if (fs.existsSync(seedPath)) {
                        const seeds = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
                        await require('../modules/task-engine/offline-task-seeds').applyOfflineTaskSeeds(
                            taskManager, seeds, require('../modules/task-engine/builtin-tasks/registry'));
                    }
                } catch (error) {
                    logError('任务引擎', `offline 任务种子恢复失败: ${error.message}`);
                }
                try {
                    const ensuredLlmServer = await taskManager.ensureBuiltinServiceInstance('llm-server', {
                        target: 'server',
                        mode: 'service'
                    });
                    log('任务引擎', `offline 已自动启动 llm-server: ${ensuredLlmServer.instanceId}`);
                } catch (error) {
                    // 本地 HTTP 服务仍需继续启动，让 /v1 通过结构化 503 暴露真实故障，便于控制端诊断。
                    logError('任务引擎', `offline 自动启动 llm-server 失败: ${error.message}`);
                }
            }

            // 注入报时任务控制函数（供语音命令"开启报时/关闭报时"使用）
            voiceCommand.setTimeAnnounceToggle(async (enabled) => {
                try {
                    const tasks = await taskManager.listTasks();
                    const announce = tasks.find(t => t.taskName === 'time.announce');
                    if (announce && announce.instances && announce.instances.length > 0) {
                        const inst = announce.instances[0];
                        await taskManager.handleWidgetAction(inst.instanceId, 'updateConfig', { enabled });
                        log('报时', (enabled ? '开启' : '关闭') + '报时（语音指令）');
                    }
                } catch (err) {
                    console.error('[语音命令] 控制报时任务失败:', err.message);
                }
            });

            aascNodeConnector = startAascNodeConnector(localIP, protocol);
        } catch (error) {
            logError('WS', `系统初始化失败: ${error.message}`);
        }

        systemMonitor.start();
        systemMonitor.onStats((stats) => {
            tui.updateSystemStats(stats);
            if (controlClients.size > 0) {
                broadcastToControls({
                    type: 'systemStats',
                    stats: stats
                });
            }
        });

        tui.startRefresh(
            () => {
                const chatCfg = chat.getConfig();
                return {
                    uptime: Math.floor((Date.now() - serverStartTime) / 1000),
                    memoryRSS: process.memoryUsage().rss,
                    memoryHeapUsed: process.memoryUsage().heapUsed,
                    memoryHeapTotal: process.memoryUsage().heapTotal,
                    protocol: useHttps ? 'https' : 'http',
                    isMuted: muteState.isMuted,
                    displayCount: displayClients.size,
                    controlCount: controlClients.size,
                    llmProfile: chat.getActiveProfile(),
                    llmApiUrl: chatCfg.apiUrl,
                    llmModel: chatCfg.model
                };
            },
            () => getDisplayList()
        );

        // serverLog 已废弃，日志推送由 logViewBind + logUpdate 节流处理
    });
}

function generateId() {
    return Math.random().toString(36).substring(2, 10);
}

const DEFAULT_CAPABILITIES = {
    mediaRendering: true,
    games: [],
    voicePlayback: true,
    voiceRecording: true,
    voiceRecognition: false,
    displayText: true,
    ttsGeneration: false,
    cameraCapture: false,
    androidControlPage: false,
    audioOutputDevices: [],
    llm: { enabled: true, supported: false, engine: 'mnn-llm' }
};

// 摄像头帧只在 WebSocket 内存中短暂转发，限制单帧大小，避免异常显示端持续推高服务端内存。
const MAX_CAMERA_PAYLOAD_SIZE = 1024 * 1024 * 2;
const MAX_CHAT_IMAGE_DATA_LENGTH = 1024 * 1024 * 8;
const displayCameraSessions = new Map();

function normalizeChatImages(images) {
    if (!Array.isArray(images) || images.length === 0) return [];
    if (images.length > 4) throw new Error('单条消息最多添加 4 张图片');
    return images.map((image) => {
        const mimeType = String(image?.mimeType || '').toLowerCase();
        const dataUrl = String(image?.dataUrl || '');
        if (!/^image\/(jpeg|jpg|png|webp|gif)$/.test(mimeType)) {
            throw new Error('只支持 JPEG、PNG、WebP 或 GIF 图片');
        }
        if (!dataUrl.startsWith(`data:${mimeType};base64,`) || dataUrl.length > MAX_CHAT_IMAGE_DATA_LENGTH) {
            throw new Error('图片数据无效或超过大小限制');
        }
        return { mimeType, dataUrl };
    });
}

function isCameraPayloadWithinLimit(imageBase64) {
    return typeof imageBase64 === 'string'
        && imageBase64.length > 0
        && imageBase64.length <= MAX_CAMERA_PAYLOAD_SIZE;
}

function sendDisplayCameraToControl(session, data) {
    if (!session?.controlSocket || session.controlSocket.readyState !== WebSocket.OPEN) return false;
    session.controlSocket.send(JSON.stringify({ ...data, displayId: session.displayId }));
    return true;
}

function closeDisplayCameraSession(requestId) {
    if (requestId) displayCameraSessions.delete(requestId);
}

function rejectDisplayCameraSessionsForDisplay(displayId, message) {
    for (const [requestId, session] of displayCameraSessions) {
        if (session.displayId !== displayId) continue;
        sendDisplayCameraToControl(session, {
            type: 'displayCameraStatus',
            requestId,
            state: 'error',
            error: message
        });
        closeDisplayCameraSession(requestId);
    }
}

// 摄像头能力关闭时终止该显示端所有在途请求，避免服务端继续转发旧帧。
function stopDisplayCameraSessionsForDisplay(displayId) {
    for (const [requestId, session] of displayCameraSessions) {
        if (session.displayId !== displayId) continue;
        sendToDisplay(displayId, { type: 'stopDisplayCamera', requestId });
        sendDisplayCameraToControl(session, {
            type: 'displayCameraStatus',
            requestId,
            state: 'stopped'
        });
        closeDisplayCameraSession(requestId);
    }
}

function rejectDisplayCameraSessionsForControl(controlSocket) {
    for (const [requestId, session] of displayCameraSessions) {
        if (session.controlSocket === controlSocket) closeDisplayCameraSession(requestId);
    }
}

// 浏览器显示端的 VAD 阈值按设备保存；不同麦克风和摆放环境的底噪不能共用一个动态值。
const DEFAULT_VAD_THRESHOLD = 0.01;
const MIN_VAD_THRESHOLD = 0.001;
const MAX_VAD_THRESHOLD = 0.2;
const DEFAULT_VAD_SILENCE_DURATION_MS = 500;
const DEFAULT_VAD_MIN_SPEECH_DURATION_MS = 300;
const MIN_VAD_DURATION_MS = 100;
const MAX_VAD_DURATION_MS = 5000;

function normalizeVadThreshold(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return DEFAULT_VAD_THRESHOLD;
    return Math.round(Math.min(MAX_VAD_THRESHOLD, Math.max(MIN_VAD_THRESHOLD, number)) * 1000000) / 1000000;
}

function normalizeVadDuration(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.round(Math.min(MAX_VAD_DURATION_MS, Math.max(MIN_VAD_DURATION_MS, number)));
}

// 声纹面板维护的是全局 VAD 时长；旧配置缺失或损坏时回退到统一默认值。
function getGlobalVoiceVadConfig() {
    return {
        vadSilenceDurationMs: normalizeVadDuration(
            config.get('voiceprint.vadSilenceDurationMs'),
            DEFAULT_VAD_SILENCE_DURATION_MS
        ),
        vadMinSpeechDurationMs: normalizeVadDuration(
            config.get('voiceprint.vadMinSpeechDurationMs'),
            DEFAULT_VAD_MIN_SPEECH_DURATION_MS
        )
    };
}

function normalizeVoiceRecordingMode(value) {
    return DISPLAY_RECORDING_MODES.includes(value) ? value : 'asr';
}

const VOICE_CAPTURE_MODES = ['webview', 'native'];
const DEFAULT_VOICE_CAPTURE_MODE = 'webview';
const DEFAULT_VOICE_INPUT_DEVICE_KEY = 'default';
const DEFAULT_AUDIO_OUTPUT_DEVICE_KEY = 'default';

function normalizeVoiceCaptureMode(value) {
    return VOICE_CAPTURE_MODES.includes(value) ? value : DEFAULT_VOICE_CAPTURE_MODE;
}

function normalizeVoiceInputDeviceKey(value) {
    if (typeof value !== 'string') return DEFAULT_VOICE_INPUT_DEVICE_KEY;
    const normalized = value.trim();
    if (!normalized || normalized.length > 512) return DEFAULT_VOICE_INPUT_DEVICE_KEY;
    return normalized;
}

function normalizeAudioOutputDeviceKey(value) {
    if (typeof value !== 'string') return DEFAULT_AUDIO_OUTPUT_DEVICE_KEY;
    const normalized = value.trim();
    if (!normalized || normalized.length > 512) return DEFAULT_AUDIO_OUTPUT_DEVICE_KEY;
    return normalized;
}

function normalizeAudioInputDevice(device) {
    if (!device || typeof device !== 'object') return null;
    const key = normalizeVoiceInputDeviceKey(device.key);
    if (key === DEFAULT_VOICE_INPUT_DEVICE_KEY && device.key !== DEFAULT_VOICE_INPUT_DEVICE_KEY) return null;
    return {
        key,
        deviceId: typeof device.deviceId === 'string' ? device.deviceId.slice(0, 512) : '',
        id: Number.isInteger(device.id) ? device.id : null,
        type: Number.isInteger(device.type) ? device.type : 0,
        typeName: typeof device.typeName === 'string' ? device.typeName.slice(0, 120) : '',
        name: typeof device.name === 'string'
            ? device.name.slice(0, 160)
            : (typeof device.label === 'string' ? device.label.slice(0, 160) : ''),
        label: typeof device.label === 'string' ? device.label.slice(0, 160) : '',
        address: typeof device.address === 'string' ? device.address.slice(0, 256) : '',
        legacyKey: typeof device.legacyKey === 'string' ? device.legacyKey.slice(0, 512) : ''
    };
}

function normalizeAudioInputDevices(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const normalizeList = (items) => (Array.isArray(items) ? items : [])
        .slice(0, 64)
        .map(normalizeAudioInputDevice)
        .filter(Boolean);
    return {
        webview: normalizeList(source.webview),
        native: normalizeList(source.native)
    };
}

function normalizeAudioOutputDevice(device) {
    if (!device || typeof device !== 'object') return null;
    const key = normalizeAudioOutputDeviceKey(device.key);
    if (key === DEFAULT_AUDIO_OUTPUT_DEVICE_KEY && device.key !== DEFAULT_AUDIO_OUTPUT_DEVICE_KEY) return null;
    return {
        key,
        id: Number.isInteger(device.id) ? device.id : null,
        type: Number.isInteger(device.type) ? device.type : 0,
        typeName: typeof device.typeName === 'string' ? device.typeName.slice(0, 120) : '',
        name: typeof device.name === 'string' ? device.name.slice(0, 160) : '',
        address: typeof device.address === 'string' ? device.address.slice(0, 256) : '',
        legacyKey: typeof device.legacyKey === 'string' ? device.legacyKey.slice(0, 512) : ''
    };
}

function normalizeAudioOutputDevices(value) {
    const items = Array.isArray(value) ? value : [];
    return items
        .slice(0, 64)
        .map(normalizeAudioOutputDevice)
        .filter(Boolean);
}

const SUB_DISPLAY_CAPABILITIES = {
    mediaRendering: false,
    voicePlayback: true,
    voiceRecording: true,
    voiceRecognition: true,
    displayText: false,
    ttsGeneration: false,
    llm: { enabled: true, supported: false, engine: 'mnn-llm' }
};

// 用户能力覆盖只影响对应显示端；voiceRecognition 也允许控制端明确开启/关闭，
// 服务器仍按 displayClients 的插入顺序选择第一个可用 ASR 提供端。
function normalizeDisplayUserCapabilities(capabilities) {
    const source = capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)
        ? capabilities
        : {};
    const normalized = { ...source };
    if (Object.prototype.hasOwnProperty.call(source, 'cameraCapture')) {
        // 摄像头开关只接受严格布尔值；异常输入按关闭处理，避免意外打开采集。
        normalized.cameraCapture = source.cameraCapture === true;
    }
    // Android 控制端是显示端原生能力声明，不能由控制端伪造或关闭。
    delete normalized.androidControlPage;
    delete normalized.games;
    // 声纹可用性是引擎与声纹库的实际状态，录音开关转发的旧快照不能成为永久人工覆盖。
    delete normalized.voiceprintAvailable;
    if (Object.prototype.hasOwnProperty.call(source, 'llm')) {
        normalized.llm = source.llm
            && typeof source.llm === 'object'
            && !Array.isArray(source.llm)
            && typeof source.llm.enabled === 'boolean'
            ? { enabled: source.llm.enabled }
            : {};
    }
    return normalized;
}

function mergeDisplayCapabilities(capabilities, userCapabilities = null) {
    const source = capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)
        ? capabilities
        : {};
    const merged = {
        ...DEFAULT_CAPABILITIES,
        ...source,
        llm: {
            ...DEFAULT_CAPABILITIES.llm,
            ...(source.llm && typeof source.llm === 'object' && !Array.isArray(source.llm)
                ? source.llm
                : {})
        }
    };
    const normalizedUserCapabilities = normalizeDisplayUserCapabilities(userCapabilities);
    return {
        ...merged,
        ...normalizedUserCapabilities,
        llm: {
            ...merged.llm,
            ...(normalizedUserCapabilities.llm || {})
        }
    };
}

const DEFAULT_DYNAMIC_FIT_CONFIG = Object.freeze({
    transitionSeconds: 3,
    holdSeconds: 2
});

function normalizeDynamicFitConfig(value) {
    const source = value && typeof value === 'object' ? value : {};
    const normalizeSeconds = (candidate, fallback) => {
        const number = Number(candidate);
        if (!Number.isFinite(number) || number <= 0) return fallback;
        return Math.round(Math.min(number, 300) * 10) / 10;
    };
    return {
        transitionSeconds: normalizeSeconds(source.transitionSeconds, DEFAULT_DYNAMIC_FIT_CONFIG.transitionSeconds),
        holdSeconds: normalizeSeconds(source.holdSeconds, DEFAULT_DYNAMIC_FIT_CONFIG.holdSeconds)
    };
}

const { updateBackgroundMedia } = require('../modules/media/background-media');

function createDisplayState() {
    return {
        currentMedia: null,
        backgroundMedia: null,
        showStatusBar: true,
        mmdVisible: true,
        currentMediaProgress: null,
        mediaLoop: normalizeMediaLoop(),
        mediaLoopToken: createMediaLoopToken(),
        currentHtmlScroll: null,
        rotation: 0,
        fit: 'contain',
        dynamicFitConfig: { ...DEFAULT_DYNAMIC_FIT_CONFIG },
        autoBlackBorders: true,
        blackBorderTransition: true,
        crop: { x: 0, y: 0, width: 100, height: 100 },
        volume: 100,
        isPlaying: false,
        // 仅保存可恢复的文本播放样式与进度，不保存临时播放列表中的 base64 文本内容。
        textStyle: null,
        currentTextProgress: null,
        canvasSize: { width: 1920, height: 1080 },
        browserInfo: null,
        capabilities: null,
        cpuStatus: null,
        llmStatus: null,
        vadThreshold: DEFAULT_VAD_THRESHOLD,
        vadSilenceDurationMs: DEFAULT_VAD_SILENCE_DURATION_MS,
        vadMinSpeechDurationMs: DEFAULT_VAD_MIN_SPEECH_DURATION_MS,
        voiceContinuousEnabled: true,
        voiceRecordingMode: 'asr',
        voiceCaptureMode: DEFAULT_VOICE_CAPTURE_MODE,
        voiceInputDeviceKey: DEFAULT_VOICE_INPUT_DEVICE_KEY,
        voiceCaptureStatus: null,
        audioOutputDeviceKey: DEFAULT_AUDIO_OUTPUT_DEVICE_KEY,
        audioOutputStatus: null,
        voiceConversation: createConversationState(true)
    };
}

function getDisplayVoiceAssistantNames() {
    // 会话唤醒只匹配明确配置过的角色列表和聊天模板，不把语音模块内部 defaultName 当作默认唤醒词。
    const templateNames = chat.getTemplates()
        .map(template => template?.name)
        .filter(Boolean);
    return [
        ...voiceCommand.getConfiguredAssistantNames(),
        ...templateNames
    ].filter(Boolean);
}

function getTemporaryConversationSnapshot() {
    const currentMessages = new Map(temporaryConversation.messages.map(message => [message.id, message]));
    const messages = getContinuousTemporaryConversationHistory(chat.getHistory({ preserveThink: true }))
        .map(message => ({ ...message, ...currentMessages.get(message.id) }));
    return {
        id: temporaryConversation.id,
        startedAt: temporaryConversation.startedAt,
        displayId: temporaryConversation.displayId,
        roleName: temporaryConversation.roleName,
        templateId: temporaryConversation.templateId,
        messages,
        historyGroups: []
    };
}

function normalizeTemporaryConversationRole(roleName) {
    const normalizedName = String(roleName || '').trim();
    if (!normalizedName) {
        return { roleName: null, templateId: null };
    }

    const template = chat.getTemplateByName(normalizedName);
    return {
        roleName: template?.name || normalizedName,
        templateId: template?.id || template?.name || normalizedName
    };
}

function resolveTemporaryConversationRole(roleName) {
    const role = normalizeTemporaryConversationRole(roleName);
    const template = role.roleName ? chat.getTemplateByName(role.roleName) : null;
    if (!template?.name || !String(template.content || '').trim()) return null;
    return {
        roleName: template.name,
        templateId: template.id || template.name
    };
}

function broadcastTemporaryConversation(action = 'snapshot') {
    broadcastToControls({
        type: 'temporaryConversation',
        action,
        conversation: getTemporaryConversationSnapshot()
    });
}

function clearTemporaryChatHistory(options = {}) {
    return chatHistoryClear.clear({ ...options, mode: 'temporary' });
}

function getTemporaryConversationHistoryContext() {
    return getContinuousTemporaryConversationHistory(chat.getHistory());
}

function replaceTemporaryConversation(displayId, roleName = null) {
    clearPendingConversationConfirmation(displayId, 'temporaryConversationReplaced');
    const role = normalizeTemporaryConversationRole(roleName);
    temporaryConversation = {
        id: generateCorrelationId('temporary-chat'),
        startedAt: Date.now(),
        displayId: displayId || null,
        roleName: role.roleName,
        templateId: role.templateId,
        messages: []
    };

    for (const [otherDisplayId, otherDisplayData] of displayClients.entries()) {
        if (otherDisplayId === displayId) continue;
        const otherState = otherDisplayData.state?.voiceConversation;
        if (otherState?.windowType !== 'temporary'
            || !['activeGroup', 'activePrivate'].includes(otherState.state)) continue;
        clearPendingConversationConfirmation(otherDisplayId, 'temporaryConversationReplaced');
        clearDisplayConversationTimer(otherDisplayId);
        setDisplayConversationState(
            otherDisplayId,
            {
                ...createConversationState(true),
                state: 'activeGroup',
                windowType: 'temporary',
                lastValidInputAt: Date.now()
            },
            'temporaryConversationReplaced'
        );
        armDisplayConversationTimer(otherDisplayId);
    }
    broadcastTemporaryConversation('reset');
    return temporaryConversation.id;
}

function ensureTemporaryConversation(displayId) {
    // 控制端刷新或多个控制端并行发送时，始终复用服务端当前唯一实例；只有首次发送才创建实例。
    return temporaryConversation.id || replaceTemporaryConversation(displayId);
}

function clearTemporaryConversation(options = {}) {
    const history = clearTemporaryChatHistory({ ...options, sessionId: temporaryConversation.id,
        // 临时会话的所属显示端由服务器确定，控制端当前选中项可能已切换。
        ...(temporaryConversation.displayId ? { displayIds: [temporaryConversation.displayId] } : {}) });
    temporaryConversation.messages = [];
    broadcastTemporaryConversation('clear');
    return history;
}

function appendTemporaryConversationMessage(message, conversationId) {
    if (!conversationId || conversationId !== temporaryConversation.id || !message?.content) return;
    temporaryConversation.messages.push({
        id: message.id || generateCorrelationId('temporary-message'),
        timestamp: message.timestamp || Date.now(),
        role: message.role || 'user',
        name: message.name || (message.role === 'assistant' ? '助手' : '用户'),
        roleName: message.roleName || temporaryConversation.roleName || null,
        content: message.content,
        ...(message.images ? { images: message.images } : {}),
        ...(message.imageGeneration ? { imageGeneration: message.imageGeneration } : {}),
        ...(message.reasoning ? { reasoning: message.reasoning } : {}),
        ...(message.speech ? { speech: message.speech } : {}),
        ...(Number.isFinite(message.reasoningMs) ? { reasoningMs: message.reasoningMs } : {}),
        ...(message.inferenceMetrics?.final ? { inferenceMetrics: message.inferenceMetrics } : {}),
        // 临时会话完成后会用本快照重绘控制端聊天，须保留已由 GM 校验的协议提示。
        ...(Array.isArray(message.gameTrace) && message.gameTrace.length
            ? { gameTrace: message.gameTrace.slice(0, 128).map(entry => ({ ...entry })) } : {}),
        mode: 'temporary',
        sessionId: conversationId
    });
    broadcastTemporaryConversation('update');
}

function isDisplayVoiceListeningEnabled(displayData) {
    const capabilities = displayData?.state?.capabilities || DEFAULT_CAPABILITIES;
    return capabilities.voiceRecording === true;
}

function clearDisplayConversationTimer(displayId) {
    const timer = displayConversationTimers.get(displayId);
    if (timer) {
        clearTimeout(timer);
        displayConversationTimers.delete(displayId);
    }
}

function getRepairModeConfig() {
    const repairConfig = config.get('repairMode', {});
    return {
        password: typeof repairConfig?.password === 'string' ? repairConfig.password : '',
        role: typeof repairConfig?.role === 'string' ? repairConfig.role.trim() : ''
    };
}

function clearRepairModeTimer(displayId) {
    const timer = repairModeTimers.get(displayId);
    if (!timer) return;
    clearTimeout(timer);
    repairModeTimers.delete(displayId);
}

function isRepairModeTtsSuppressed() {
    return repairModeTtsSuppressed;
}

function scheduleRepairModeTimer(displayId, expiresAt) {
    clearRepairModeTimer(displayId);
    const delay = Math.max(0, expiresAt - Date.now());
    const timer = setTimeout(() => {
        const state = repairModeStates.get(displayId);
        if (!state || state.expiresAt !== expiresAt) return;
        const wasActive = state.state === 'active';
        repairModeStates.delete(displayId);
        repairModeTimers.delete(displayId);
        if (wasActive) {
            activeRepairModeDisplays.delete(displayId);
            if (activeRepairModeDisplays.size === 0) repairModeTtsSuppressed = false;
        }
        sendRepairModeResponse(displayId, wasActive ? '修复模式已超时退出' : '修复模式密码输入已超时');
    }, delay);
    repairModeTimers.set(displayId, timer);
}

function activateRepairMode(displayId) {
    clearPendingConversationConfirmation(displayId, 'repairMode');
    for (const key of [...voiceTtsPlaybackTimers.keys()]) {
        const separatorIndex = key.indexOf(':');
        if (separatorIndex < 0) continue;
        finishVoiceTtsPlayback(key.slice(0, separatorIndex), key.slice(separatorIndex + 1), 'repairMode');
    }
    activeRepairModeDisplays.add(displayId);
    if (repairModeTtsSuppressed) return;
    repairModeTtsSuppressed = true;
    sendToDisplaysWithCapability('voicePlayback', {
        type: 'tts',
        action: 'stop'
    });
}

function clearRepairMode(displayId, reason = 'cleared') {
    clearRepairModeTimer(displayId);
    const state = repairModeStates.get(displayId);
    repairModeStates.delete(displayId);
    if (state?.state === 'active') activeRepairModeDisplays.delete(displayId);
    if (activeRepairModeDisplays.size === 0) repairModeTtsSuppressed = false;
    return state ? { ...state, reason } : null;
}

async function sendRepairModeResponse(displayId, text) {
    if (!displayId || !text) return;
    sendToDisplay(displayId, {
        type: 'voiceCommand',
        action: 'response',
        text
    });
    try {
        await sendVoiceInputTtsSentences(text, displayId, { allowRepairModeTts: true });
    } catch (error) {
        logError('修复模式', `响应 TTS 失败: ${error.message}`);
    }
}

function isRepairModePasswordInput(displayId) {
    return repairModeStates.get(displayId)?.state === 'awaitingPassword';
}

function beginRepairMode(displayId) {
    const repairConfig = getRepairModeConfig();
    const result = beginRepairModeEntry(repairModeStates.get(displayId), {
        passwordConfigured: repairConfig.password.length > 0,
        role: repairConfig.role,
        now: Date.now(),
        passwordTimeoutMs: REPAIR_PASSWORD_TIMEOUT_MS
    });
    repairModeStates.set(displayId, result.state);
    if (result.event.type === 'passwordUnavailable') {
        void sendRepairModeResponse(displayId, '修复模式未配置密码');
        return result;
    }
    scheduleRepairModeTimer(displayId, result.state.expiresAt);
    void sendRepairModeResponse(displayId, '请输入修复模式密码');
    return result;
}

function scheduleActiveRepairMode(displayId, state) {
    if (state?.state === 'active' && Number.isFinite(state.expiresAt)) {
        scheduleRepairModeTimer(displayId, state.expiresAt);
    }
}

async function runRepairModeAgent(displayId, state, text) {
    const role = state.role || getRepairModeConfig().role;
    if (!role || !aiRoles.list().some(item => item.name === role)) {
        await sendRepairModeResponse(displayId, '修复模式工作角色不存在，请检查配置');
        return;
    }

    const repairTtsOptions = ttsProviderService.snapshot({ businessType: BUSINESS_TYPES.AGENT_REPLY,
        templateTts: chat.getTemplateByName(role)?.tts, userText: text });
    const agentTtsStream = createAgentTtsStream({
        playOnControl: false,
        // 修复模式也遵循来源显示端优先、在线语音播放端兜底的单目标规则。
        displayId,
        displayIds: [],
        resolveDisplayId: () => {
            const targetDisplayId = resolveCurrentVoicePlaybackTarget(displayId);
            rememberVoicePlaybackTarget(displayId, targetDisplayId);
            return targetDisplayId;
        },
        ttsScheduler: createTtsGenerationScheduler(displayId, repairTtsOptions),
        splitIntoSentences: chat.splitIntoSentences,
        stripMarkdown,
        generateTTS: (ttsText) => generateTtsWithFallback(ttsText, undefined, undefined, displayId, repairTtsOptions),
        sendToControl: broadcastToControls,
        sendToDisplay,
        allowRepairModeTts: true,
        isTtsSuppressed: isRepairModeTtsSuppressed,
        onError: (error) => logError('修复模式', `工作 Agent TTS 失败: ${error.message}`)
    });

    try {
        await aiRoles.chat(role, text, {
            onStatus: () => broadcastToControls({ type: 'roleList', roles: aiRoles.list() }),
            onChunk: (chunk, message, requestId) => {
                broadcastToControls({ type: 'chatChunk', requestId: requestId || null, chunk, message });
                agentTtsStream.onChunk(chunk);
            },
            onComplete: (message, history, requestId) => {
                broadcastToControls({ type: 'chatResponse', requestId: requestId || null, success: true, message, history });
                sendToDisplay(displayId, {
                    type: 'voiceCommand',
                    action: 'response',
                    text: message,
                    detailText: message
                });
                void agentTtsStream.onComplete(message);
            },
            onError: (error) => {
                const message = error instanceof Error ? error.message : String(error);
                broadcastToControls({ type: 'chatResponse', success: false, error: message });
                void sendRepairModeResponse(displayId, `修复 Agent 处理失败：${message}`);
            }
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logError('修复模式', `工作 Agent 调用失败: ${message}`);
        await sendRepairModeResponse(displayId, `修复 Agent 处理失败：${message}`);
    }
}

async function handleRepairModeDisplayInput(displayId, text) {
    const currentState = repairModeStates.get(displayId);
    if (!currentState) return false;

    if (currentState.state === 'awaitingPassword') {
        clearRepairModeTimer(displayId);
        const repairConfig = getRepairModeConfig();
        const result = verifyRepairModePassword(currentState, text, repairConfig.password, {
            roleAvailable: Boolean(repairConfig.role) && aiRoles.list().some(item => item.name === repairConfig.role),
            now: Date.now(),
            sessionTimeoutMs: REPAIR_SESSION_TIMEOUT_MS
        });
        if (result.event.type === 'entered') {
            repairModeStates.set(displayId, result.state);
            activateRepairMode(displayId);
            scheduleActiveRepairMode(displayId, result.state);
            await sendRepairModeResponse(displayId, '密码正确，已进入修复模式。所有操作需要确认。');
        } else {
            repairModeStates.delete(displayId);
            if (result.event.type === 'roleUnavailable') {
                await sendRepairModeResponse(displayId, '修复模式工作角色不存在，请检查配置');
            } else {
                await sendRepairModeResponse(displayId, '修复模式密码错误');
            }
        }
        return true;
    }

    if (currentState.state !== 'active') return false;
    const result = handleRepairModeInput(currentState, text, Date.now());
    if (!result.event) return true;
    if (result.event.type === 'exited') {
        clearRepairMode(displayId, 'voiceExit');
        await sendRepairModeResponse(displayId, '已退出修复模式');
        return true;
    }

    const nextState = {
        ...result.state,
        expiresAt: Date.now() + REPAIR_SESSION_TIMEOUT_MS
    };
    repairModeStates.set(displayId, nextState);
    scheduleActiveRepairMode(displayId, nextState);
    if (result.event.type === 'confirmed') {
        await runRepairModeAgent(displayId, nextState, result.event.text);
    } else if (result.event.type === 'cancelled') {
        await sendRepairModeResponse(displayId, '好的，已取消修复请求');
    } else if (result.event.type === 'confirmationRequired') {
        await sendRepairModeResponse(displayId, result.event.repeat
            ? '请只说确认或取消'
            : `你要执行的是：“${result.event.text}”。请说确认或取消。`);
    }
    return true;
}

function sendDisplayConversationState(displayId, reason) {
    const displayData = displayClients.get(displayId);
    if (!displayData) return;
    const conversation = displayData.state.voiceConversation || createConversationState(true);
    sendToDisplay(displayId, {
        type: 'voiceConversationState',
        state: conversation.state,
        target: conversation.target,
        temporaryRoleName: conversation.temporaryRoleName || null,
        expiresAt: Number.isFinite(conversation.expiresAt) ? conversation.expiresAt : null,
        windowType: conversation.windowType || null,
        timerPaused: conversation.timerPaused === true,
        remainingMs: Number.isFinite(conversation.remainingMs) ? conversation.remainingMs : null,
        reason: reason || null
    });
}

function setDisplayConversationState(displayId, conversation, reason) {
    const displayData = displayClients.get(displayId);
    if (!displayData) return;
    displayData.state.voiceConversation = conversation;
    sendDisplayConversationState(displayId, reason);
    broadcastToControls({
        type: 'voiceConversationState',
        displayId,
        state: conversation.state,
        target: conversation.target,
        temporaryRoleName: conversation.temporaryRoleName || null,
        expiresAt: Number.isFinite(conversation.expiresAt) ? conversation.expiresAt : null,
        windowType: conversation.windowType || null,
        timerPaused: conversation.timerPaused === true,
        remainingMs: Number.isFinite(conversation.remainingMs) ? conversation.remainingMs : null,
        reason: reason || null
    });
}

function getDisplayConversationRemainingMs(conversation, fallbackWindowMs) {
    if (conversation?.timerPaused === true && Number.isFinite(conversation.remainingMs)) {
        return Math.max(0, conversation.remainingMs);
    }
    if (Number.isFinite(conversation?.expiresAt)) {
        return Math.max(0, conversation.expiresAt - Date.now());
    }
    return fallbackWindowMs;
}

function armDisplayConversationTimer(displayId, options = {}) {
    clearDisplayConversationTimer(displayId);
    const displayData = displayClients.get(displayId);
    const current = displayData?.state?.voiceConversation;
    if (!displayData || !['activeGroup', 'activePrivate'].includes(current?.state)) return;

    // 服务端是会话到期时间的唯一来源；显示端据此展示倒计时，避免本地计时与实际退出时刻漂移。
    const windowMs = getVoiceConversationWindowMs(current.windowType);
    const optionRemainingMs = Number(options.remainingMs);
    const timerMs = Number.isFinite(optionRemainingMs)
        ? Math.max(0, optionRemainingMs)
        : windowMs;
    if (displayData.state.chatLayerVisible === true) {
        const remainingMs = Number.isFinite(displayData.state.chatLayerPauseRemainingMs)
            ? Math.max(0, displayData.state.chatLayerPauseRemainingMs)
            : getDisplayConversationRemainingMs(current, timerMs);
        displayData.state.chatLayerPauseRemainingMs = remainingMs;
        setDisplayConversationState(displayId, {
            ...current,
            expiresAt: null,
            timerPaused: true,
            remainingMs
        }, options.reason || 'chatLayerOpened');
        return;
    }
    const expiresAt = Date.now() + timerMs;
    setDisplayConversationState(displayId, {
        ...current,
        expiresAt,
        timerPaused: false,
        remainingMs: null
    }, options.reason || 'conversationTimerStarted');
    const timer = setTimeout(() => {
        const displayData = displayClients.get(displayId);
        if (!displayData || !isDisplayVoiceListeningEnabled(displayData)) return;
        const conversation = displayData.state.voiceConversation;
        if (!['activeGroup', 'activePrivate'].includes(conversation?.state)) return;
        displayData.state.chatLayerPauseRemainingMs = null;
        setDisplayConversationState(displayId, createConversationState(true), 'timeout');
        log('语音', `显示端 ${displayId} ${Math.round(timerMs / 1000)}秒无有效对话，等待重新唤醒`);
    }, timerMs);
    displayConversationTimers.set(displayId, timer);
}

function pauseDisplayConversationTimer(displayId, reason = 'ttsPlaybackStarted') {
    clearDisplayConversationTimer(displayId);
    const displayData = displayClients.get(displayId);
    const current = displayData?.state?.voiceConversation;
    if (!displayData || !['activeGroup', 'activePrivate'].includes(current?.state)) return false;
    if (current.timerPaused === true) return true;

    const fallbackWindowMs = getVoiceConversationWindowMs(current.windowType);
    const remainingMs = Number.isFinite(current.expiresAt)
        ? Math.max(0, current.expiresAt - Date.now())
        : fallbackWindowMs;
    setDisplayConversationState(displayId, {
        ...current,
        timerPaused: true,
        remainingMs
    }, reason);
    return true;
}

function resumeDisplayConversationTimer(displayId, options = {}) {
    const displayData = displayClients.get(displayId);
    const current = displayData?.state?.voiceConversation;
    if (!current || !['activeGroup', 'activePrivate'].includes(current.state)) return false;
    if (displayData.state.chatLayerVisible === true) return false;
    const preserveRemaining = options.preserveRemaining === true
        && Number.isFinite(current.remainingMs);
    const remainingMs = preserveRemaining ? Math.max(0, current.remainingMs) : null;
    displayData.state.chatLayerPauseRemainingMs = null;
    armDisplayConversationTimer(displayId, {
        ...(remainingMs !== null ? { remainingMs } : {}),
        reason: options.reason || 'conversationTimerStarted'
    });
    return true;
}

// 生成中的语音回复也属于当前播报批次；队列在两句之间暂时为空时仍保持倒计时暂停。
function beginDisplayConversationTtsGeneration(displayId) {
    const displayData = displayClients.get(displayId);
    if (!displayData || !['activeGroup', 'activePrivate'].includes(displayData.state.voiceConversation?.state)) {
        return null;
    }
    const token = Symbol('voice-tts-generation');
    const tokens = displayConversationTtsGenerationTokens.get(displayId) || new Set();
    tokens.add(token);
    displayConversationTtsGenerationTokens.set(displayId, tokens);
    pauseDisplayConversationTimer(displayId, 'ttsGenerationStarted');
    return token;
}

function endDisplayConversationTtsGeneration(displayId, token) {
    if (!token) return;
    const tokens = displayConversationTtsGenerationTokens.get(displayId);
    if (!tokens?.delete(token)) return;
    if (tokens.size > 0) return;
    displayConversationTtsGenerationTokens.delete(displayId);
    if (displayConversationTtsPlaybackKeys.get(displayId)?.size) return;
    resumeDisplayConversationTimer(displayId, { reason: 'ttsPlaybackFinished' });
}

function handleVoiceConversationTtsFinished(displayId, displayData) {
    if (!isDisplayVoiceListeningEnabled(displayData)
        || !['activeGroup', 'activePrivate'].includes(displayData.state.voiceConversation?.state)
        || displayConversationTtsGenerationTokens.get(displayId)?.size
        || displayConversationTtsPlaybackKeys.get(displayId)?.size
        || (displayConversationTimers.has(displayId)
            && displayData.state.voiceConversation.timerPaused !== true)) return false;
    armDisplayConversationTimer(displayId);
    const windowSeconds = Math.round(
        getVoiceConversationWindowMs(displayData.state.voiceConversation.windowType) / 1000
    );
    log('语音', `显示端 ${displayId} TTS 播放完成，重新计时${windowSeconds}秒`);
    return true;
}

function normalizeDisplayChatVoiceContext(data) {
    const mode = data?.mode === 'private' ? 'private' : 'group';
    const target = mode === 'private' ? String(data?.target || '').trim() : null;
    if (mode === 'private' && !target) return { mode: 'group', target: null };
    return { mode, target };
}

function handleDisplayChatVisibility(displayId, data) {
    const displayData = displayClients.get(displayId);
    if (!displayData || typeof data?.visible !== 'boolean') return;

    const visible = data.visible === true;
    const context = normalizeDisplayChatVoiceContext(data);
    displayData.state.chatLayerVisible = visible;
    displayData.state.chatLayerVoiceMode = context.mode;
    displayData.state.chatLayerVoiceTarget = context.target;

    if (!isDisplayVoiceListeningEnabled(displayData)) {
        displayData.state.chatLayerPauseRemainingMs = null;
        return;
    }

    const current = displayData.state.voiceConversation || createConversationState(true);
    if (visible) {
        const fallbackWindowMs = getVoiceConversationWindowMs(current.windowType || 'conversation');
        const remainingMs = ['activeGroup', 'activePrivate'].includes(current.state)
            ? getDisplayConversationRemainingMs(current, fallbackWindowMs)
            : fallbackWindowMs;
        clearDisplayConversationTimer(displayId);
        clearPendingConversationConfirmation(displayId, 'chatLayerOpened');
        displayData.state.chatLayerPauseRemainingMs = remainingMs;
        setDisplayConversationState(displayId, {
            ...current,
            state: context.mode === 'private' ? 'activePrivate' : 'activeGroup',
            target: context.target,
            lastValidInputAt: Date.now(),
            windowType: current.windowType || 'conversation',
            expiresAt: null,
            timerPaused: true,
            remainingMs
        }, 'chatLayerOpened');
        return;
    }

    const ttsPlaybackKeys = displayConversationTtsPlaybackKeys.get(displayId);
    if (ttsPlaybackKeys?.size) return;
    if (['activeGroup', 'activePrivate'].includes(current.state) && current.timerPaused === true) {
        resumeDisplayConversationTimer(displayId, {
            preserveRemaining: true,
            reason: 'chatLayerClosed'
        });
    }
}

function clearDisplayConversationTtsPlaybackKey(displayId, playbackKey) {
    const keys = displayConversationTtsPlaybackKeys.get(displayId);
    if (!keys) return;
    keys.delete(playbackKey);
    if (keys.size === 0) {
        displayConversationTtsPlaybackKeys.delete(displayId);
        if (displayConversationTtsGenerationTokens.get(displayId)?.size) return;
        const displayData = displayClients.get(displayId);
        if (displayData?.state?.chatLayerVisible === true) return;
        resumeDisplayConversationTimer(displayId, {
            preserveRemaining: Number.isFinite(displayData?.state?.chatLayerPauseRemainingMs),
            reason: 'ttsPlaybackFinished'
        });
    }
}

function restoreOfflineChatSelection(displayId) {
    if (!OFFLINE_NODE_MODE) return;
    const displayData = displayClients.get(displayId);
    if (!displayData || !isDisplayVoiceListeningEnabled(displayData)) return;
    // 只补齐新连接的私聊上下文，保留已激活或临时会话；不改变聊天面板与麦克风开关。
    if (displayData.state.voiceConversation?.state !== 'waitingWake') return;
    const updates = buildManualChatVoiceConversationUpdates({
        offlineMode: true,
        source: 'offlineRestore',
        chatSession: chat.getSession(),
        displays: [{ displayId, voiceRecordingEnabled: true }]
    });
    for (const update of updates) {
        displayData.state.voiceConversation = update.conversation;
        armDisplayConversationTimer(displayId, { reason: 'offlineChatRestored' });
    }
}

function syncDisplayConversationListeningState(displayId, reason) {
    const displayData = displayClients.get(displayId);
    if (!displayData) return;
    if (!isDisplayVoiceListeningEnabled(displayData)) {
        clearDisplayConversationTimer(displayId);
        displayData.state.chatLayerPauseRemainingMs = null;
        clearPendingConversationConfirmation(displayId, 'listeningDisabled');
        clearRepairMode(displayId, 'listeningDisabled');
        setDisplayConversationState(displayId, createConversationState(false), reason || 'listeningDisabled');
        return;
    }
    const current = displayData.state.voiceConversation;
    if (!current || current.state === 'disabled') {
        setDisplayConversationState(displayId, createConversationState(true), reason || 'listeningEnabled');
        if (displayData.state.chatLayerVisible === true) {
            handleDisplayChatVisibility(displayId, {
                visible: true,
                mode: displayData.state.chatLayerVoiceMode,
                target: displayData.state.chatLayerVoiceTarget
            });
        }
    }
}

function sendConversationPrompt(displayId, text) {
    if (!displayId || !text) return;
    (async () => {
        try {
            await sendVoiceInputTtsSentences(text, displayId);
            // 唤醒状态提示仍只在触发显示端展示文字，不再携带会导致该端独占播放的 audioUrl。
            sendToDisplay(displayId, {
                type: 'voiceCommand',
                action: 'response',
                text
            });
        } catch (error) {
            logError('语音', `唤醒提示 TTS 失败: ${error.message}`);
        }
    })();
}

function getConversationConfirmationConfig() {
    return {
        mode: conversationConfirmationMode,
        manualTimeoutMs: MANUAL_CONFIRMATION_TIMEOUT_MS,
        autoCancelWindowMs: AUTO_CONFIRMATION_WINDOW_MS
    };
}

function setConversationConfirmationMode(mode, source = 'control') {
    conversationConfirmationMode = normalizeConversationConfirmationMode(mode);
    voiceCommand.setConversationConfirmationMode(conversationConfirmationMode);
    if (conversationConfirmationMode === 'off') {
        for (const displayId of pendingConversationConfirmations.keys()) {
            clearPendingConversationConfirmation(displayId, 'modeDisabled');
        }
    }
    config.set('voiceCommand.conversationConfirmationMode', conversationConfirmationMode);
    broadcastToControls({
        type: 'conversationConfirmationConfig',
        ...getConversationConfirmationConfig(),
        source
    });
    log('语音', `全局对话确认模式已${conversationConfirmationMode === 'off' ? '关闭' : '设置为' + conversationConfirmationMode}`);
    return conversationConfirmationMode;
}

function clearConversationConfirmationTimer(displayId) {
    const timer = conversationConfirmationTimers.get(displayId);
    if (timer) {
        clearTimeout(timer);
        conversationConfirmationTimers.delete(displayId);
    }
}

function clearPendingConversationConfirmation(displayId, reason = 'cleared') {
    clearConversationConfirmationTimer(displayId);
    const record = pendingConversationConfirmations.get(displayId);
    if (!record) return null;
    pendingConversationConfirmations.delete(displayId);
    sendToDisplay(displayId, {
        type: 'voiceCommand',
        action: 'conversationConfirmClear',
        confirmationId: record.id,
        reason
    });
    return record;
}

function scheduleConversationConfirmationTimeout(displayId, expiresAt) {
    clearConversationConfirmationTimer(displayId);
    const delay = Math.max(0, expiresAt - Date.now());
    const timer = setTimeout(() => {
        const record = pendingConversationConfirmations.get(displayId);
        if (!record) return;
        const result = resolveConversationConfirmation(record, 'timeout', Date.now());
        if (result.action === 'confirm') {
            void submitPendingConversationConfirmation(displayId, record, 'auto');
        } else if (result.action === 'cancel') {
            clearPendingConversationConfirmation(displayId, 'timeout');
        }
    }, delay);
    conversationConfirmationTimers.set(displayId, timer);
}

function beginAutoConversationConfirmationWindow(displayId, now = Date.now()) {
    const record = pendingConversationConfirmations.get(displayId);
    if (!record || record.mode !== 'auto' || Number.isFinite(record.cancelUntil)) return false;
    const nextRecord = markConversationConfirmationTtsFinished(record, now);
    pendingConversationConfirmations.set(displayId, nextRecord);
    sendToDisplay(displayId, {
        type: 'voiceCommand',
        action: 'conversationConfirmWindow',
        confirmationId: nextRecord.id,
        expiresAt: nextRecord.cancelUntil
    });
    scheduleConversationConfirmationTimeout(displayId, nextRecord.cancelUntil);
    return true;
}

// 自动确认必须等待确认提示涉及的所有实际播放目标完成，避免远程播报尚未结束时提前提交原话。
function handleConversationConfirmationPlaybackFinished(playbackDisplayId, playbackId, reason = 'finished') {
    if (!playbackDisplayId || !playbackId) return false;
    const playbackKey = getVoiceTtsPlaybackKey(playbackDisplayId, playbackId);
    let handled = false;
    for (const [displayId, record] of pendingConversationConfirmations.entries()) {
        if (!record.playbackKeys?.has(playbackKey)) continue;
        record.playbackKeys.delete(playbackKey);
        handled = true;
        log('语音', `对话确认 TTS 播放${reason === 'finished' ? '完成' : '结束'} displayId=${playbackDisplayId}`);
        if (record.mode === 'auto' && record.playbackKeys.size === 0) {
            beginAutoConversationConfirmationWindow(displayId);
        }
    }
    return handled;
}

async function sendConversationConfirmationResult(displayId, text) {
    sendToDisplay(displayId, {
        type: 'voiceCommand',
        action: 'response',
        text
    });
    try {
        await sendVoiceInputTtsSentences(text, displayId);
    } catch (error) {
        logError('语音', `对话确认结果 TTS 失败: ${error.message}`);
    }
}

async function submitPendingConversationConfirmation(displayId, record, reason = 'confirmed') {
    const current = pendingConversationConfirmations.get(displayId);
    if (!current || current.id !== record.id) return false;
    clearPendingConversationConfirmation(displayId, reason);
    await handleChatMessage({
        content: record.text,
        displayContent: record.text,
        displayId,
        voiceOriginDisplayId: displayId,
        routeVoiceToPreferredDisplay: true,
        mode: record.chatMode,
        target: record.target,
        sessionId: record.sessionId,
        templateTarget: record.templateTarget,
        temporaryConversation: record.temporaryConversation === true,
        temporaryConversationId: record.temporaryConversationId || null,
        sendToControl: broadcastToControls
    });
    return true;
}

async function handlePendingConversationConfirmation(displayId, text) {
    const record = pendingConversationConfirmations.get(displayId);
    if (!record) return false;
    const action = parseConversationConfirmationAction(text);
    if (!action) return false;
    const result = resolveConversationConfirmation(record, action, Date.now());
    if (result.action === 'pending') return true;
    if (result.action === 'confirm') {
        await submitPendingConversationConfirmation(displayId, record, 'confirmed');
        return true;
    }
    clearPendingConversationConfirmation(displayId, 'cancelled');
    await sendConversationConfirmationResult(displayId, '好的，已取消这次对话');
    return true;
}

function requestConversationConfirmation(displayId, text, options = {}) {
    const session = chat.getSession();
    clearPendingConversationConfirmation(displayId, 'replaced');
    const record = {
        ...createPendingConversationConfirmation(
            text,
            displayId,
            conversationConfirmationMode,
            Date.now()
        ),
        playbackKeys: new Set(),
        chatMode: session.mode === 'private' ? 'private' : 'group',
        target: session.mode === 'private' ? session.privateTarget || null : null,
        sessionId: session.privateSessionId || 'default',
        templateTarget: session.mode === 'private' ? session.privateTarget || null : null,
        temporaryConversation: options.temporaryConversation === true,
        temporaryConversationId: options.temporaryConversationId || null
    };
    const promptText = `你刚才说的是：“${record.text}”。请说确认或取消。`;
    pendingConversationConfirmations.set(displayId, record);
    sendToDisplay(displayId, {
        type: 'voiceCommand',
        action: 'conversationConfirm',
        confirmationId: record.id,
        text: promptText,
        detailText: promptText,
        expiresAt: record.expiresAt,
        mode: record.mode
    });
    if (record.mode === 'manual') {
        scheduleConversationConfirmationTimeout(displayId, record.expiresAt);
    }
    (async () => {
        try {
            const targetCount = await sendVoiceInputTtsSentences(promptText, displayId, {
                onPlaybackStarted: ({ displayId: playbackDisplayId, playbackId }) => {
                    record.playbackKeys.add(getVoiceTtsPlaybackKey(playbackDisplayId, playbackId));
                }
            });
            if (record.mode === 'auto' && targetCount === 0) {
                beginAutoConversationConfirmationWindow(displayId);
            }
        } catch (error) {
            logError('语音', `对话确认提示 TTS 失败: ${error.message}`);
            if (record.mode === 'auto') {
                beginAutoConversationConfirmationWindow(displayId);
            }
        }
    })();
    return record;
}

function handleDisplayConversationInput(displayId, text) {
    const displayData = displayClients.get(displayId);
    if (!displayData || !isDisplayVoiceListeningEnabled(displayData)) {
        return { accepted: false, state: createConversationState(false), event: null };
    }

    // 未标记为 Node 的其他子显示端暂时沿用旧语音命令路径。
    if (displayData.isSubDisplay && !displayData.isNodeSubDisplay) {
        return {
            accepted: true,
            state: displayData.state.voiceConversation || createConversationState(true),
            event: { type: 'input' }
        };
    }

    const current = displayData.state.voiceConversation || createConversationState(true);
    const result = reduceConversationInput(
        current,
        text,
        getDisplayVoiceAssistantNames(),
        Date.now(),
        {
            isBuiltin: voiceCommand.isWakeFreeVoiceCommand,
            addressedGroupMode: getVoiceConversationWindowConfig().addressedGroupMode
        }
    );
    if (!result.accepted) return result;

    const startsTemporaryConversation = result.event?.windowType === 'temporary'
        || result.event?.temporaryConversationStarted === true;
    if (startsTemporaryConversation) {
        const temporaryRoleName = result.event?.assistantName
            || result.event?.addressedAssistant
            || null;
        result.temporaryConversationId = replaceTemporaryConversation(displayId, temporaryRoleName);
    }

    setDisplayConversationState(displayId, result.state, result.event?.type || 'input');
    clearDisplayConversationTimer(displayId);

    if (result.event?.type === 'wake') {
        if (result.event.mode === 'private') {
            chat.setMode('private', result.event.target, {
                source: 'displayVoice',
                displayId
            });
            broadcastToControls({
                type: 'privateMode',
                target: result.event.target,
                displayId,
                source: 'displayVoice'
            });
            sendConversationPrompt(displayId, `已进入与${result.event.target}的私聊`);
        } else {
            chat.setMode('group', null, { source: 'displayVoice', displayId });
            broadcastToControls({ type: 'groupMode', displayId, source: 'displayVoice' });
            sendConversationPrompt(
                displayId,
                result.event.windowType === 'temporary'
                    ? pickTemporaryPrompt(TEMPORARY_WAKE_PROMPTS)
                    : '已进入群聊模式'
            );
        }
    } else if (result.event?.type === 'endGroup') {
        chat.setMode('group', null, { source: 'displayVoice', displayId });
        broadcastToControls({ type: 'groupMode', displayId, source: 'displayVoice' });
        clearDisplayConversationTimer(displayId);
        sendConversationPrompt(displayId, '群聊已退出，请再次唤醒');
    } else if (result.event?.type === 'end') {
        chat.setMode('group', null, { source: 'displayVoice', displayId });
        broadcastToControls({ type: 'groupMode', displayId, source: 'displayVoice' });
        clearDisplayConversationTimer(displayId);
        sendConversationPrompt(displayId, '对话已结束，请再次唤醒');
    } else if (result.event?.type === 'endPrivate') {
        chat.setMode('group', null, { source: 'displayVoice', displayId });
        broadcastToControls({ type: 'groupMode', displayId, source: 'displayVoice' });
        clearDisplayConversationTimer(displayId);
        sendConversationPrompt(displayId, '私聊已结束，请再次唤醒');
    } else if (result.event?.type === 'endTemporary') {
        chat.setMode('group', null, { source: 'displayVoice', displayId });
        broadcastToControls({ type: 'groupMode', displayId, source: 'displayVoice' });
        clearDisplayConversationTimer(displayId);
        sendConversationPrompt(displayId, '临时对话已结束，请再次唤醒');
    } else if (result.event?.type === 'input' && result.event.temporaryConversationStarted) {
        chat.setMode('group', null, { source: 'displayVoice', displayId });
        broadcastToControls({ type: 'groupMode', displayId, source: 'displayVoice' });
        // 助手名带内容首次进入临时模式时先给出短确认；后续临时消息不重复播报。
        sendConversationPrompt(displayId, pickTemporaryPrompt(TEMPORARY_CONTENT_ACK_PROMPTS));
    }

    if (result.state.state !== 'waitingWake' && result.state.state !== 'disabled') {
        armDisplayConversationTimer(displayId);
    }
    return result;
}

// 播放进度高频上报只更新内存，按时间窗口持久化，避免每次 timeupdate 都同步写配置文件。
function updateDisplayPlaybackProgress(displayData, partialState, forcePersist = false) {
    if (!displayData || !partialState) return;

    Object.assign(displayData.state, partialState);
    const progressKey = displayData.displayId || displayData.ip;
    const now = Date.now();
    const lastPersistAt = displayProgressPersistAt.get(progressKey) || 0;
    const shouldPersist = forcePersist || now - lastPersistAt >= PLAYBACK_PROGRESS_PERSIST_INTERVAL_MS;
    if (!shouldPersist) return;

    displayProgressPersistAt.set(progressKey, now);
    persistDisplayState(displayData, partialState);
}

// 显示端状态以 displayId 持久化，IP 只作为旧数据迁移和日志展示字段。
function persistDisplayState(displayData, partialState, options) {
    if (!displayData) return null;
    return config.updateDisplayStateById(displayData.displayId, displayData.ip, partialState, options);
}

function normalizeMmdVisibility(value, fallback = true) {
    return typeof value === 'boolean' ? value : fallback;
}

function normalizeDisplayStatusBarVisibility(value, fallback = true) {
    return typeof value === 'boolean' ? value : fallback;
}

function updateDisplayMmdVisibility(displayData, visible) {
    if (!displayData || typeof visible !== 'boolean') {
        return { ok: false, message: 'MMD 可见性必须是布尔值' };
    }

    const normalizedVisible = normalizeMmdVisibility(visible);
    try {
        persistDisplayState(displayData, { mmdVisible: normalizedVisible }, { requireSave: true });
        displayData.state.mmdVisible = normalizedVisible;
        sendToDisplay(displayData.displayId, {
            type: 'control',
            action: 'mmdVisibility',
            value: normalizedVisible
        });
        broadcastToControls({
            type: 'mmdVisibilityChanged',
            displayId: displayData.displayId,
            visible: normalizedVisible
        });
        return { ok: true, visible: normalizedVisible };
    } catch (error) {
        logError('配置', `保存显示端 ${displayData.displayId} 的 MMD 状态失败: ${error.message}`);
        return { ok: false, message: 'MMD 状态保存失败' };
    }
}

function sendMmdVisibilityError(ws, displayId, message) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({
        type: 'mmdVisibilityError',
        displayId,
        message
    }));
}

const androidControlPageAccess = createAndroidControlPageAccess({
    sendToDisplay,
    persist: persistDisplayState
});

function normalizePlaybackProgress(currentTime, duration) {
    const time = Number(currentTime);
    const total = Number(duration);
    if (!Number.isFinite(time) || time < 0) return null;
    return {
        currentTime: time,
        duration: Number.isFinite(total) && total >= 0 ? total : 0
    };
}

app.get('/js/sentence-splitter.js', (req, res) => {
    res.type('application/javascript').sendFile(
        path.join(CODE_ROOT, 'src', 'core', 'utils', 'sentence-splitter.js')
    );
});

app.get('/js/markdown-speech.js', (req, res) => {
    res.type('application/javascript').sendFile(path.join(CODE_ROOT, 'src', 'core', 'utils', 'markdown-speech.js'));
});

app.use(express.static(path.join(CODE_ROOT, 'src', 'apps', 'web-mediacenter', 'ui', 'public'), {
  maxAge: 0, etag: true,
  setHeaders: function(res, path) {
    if (path.endsWith('.html') || path.endsWith('.js') || path.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  }
}));
app.use('/aasc', express.static(path.join(CODE_ROOT, 'src', 'framework', 'aasc')));
app.use('/auto-brain', express.static(path.join(CODE_ROOT, 'src', 'framework', 'auto-brain')));
// .mhtml 是单文件网页（MIME 打包），默认 octet-stream 会被浏览器当下载不渲染；
// 统一设为 message/rfc822（Chrome/Edge 渲染 mhtml 的标准 MIME）
function staticWithMhtmlMime(dir) {
  return express.static(dir, {
    setHeaders: (res, filePath) => {
      if (filePath.toLowerCase().endsWith('.mhtml')) {
        res.setHeader('Content-Type', 'message/rfc822');
      }
    }
  });
}

app.use('/uploads/tts', serveTtsAudio);
app.use('/uploads', staticWithMhtmlMime(UPLOADS_DIR));
chatAttachments.install(app);
chatMediaGc.start();
if (taskCodeCatalog) app.use('/res/tasks', taskCodeCatalog.middleware());
app.use('/res/tasks', express.static(path.join(PROJECT_ROOT, 'res', 'tasks')));
app.use('/models', express.static(path.join(PROJECT_ROOT, 'res', 'models')));
app.use('/js/lib', (req, res, next) => {
    try {
        const directory = taskDependencyManager.assetDirectory('onnxruntime-web');
        if (!directory) return res.status(404).send('ORT任务依赖尚未准备');
        return express.static(directory)(req, res, next);
    } catch (error) { next(error); }
});
app.use(express.json({ limit: '100mb' }));

require('../modules/media/user-media-routes').registerUserMediaRoutes(app, { service: userMediaService, getToken: () => config.get('media.userMediaCaptureToken', '') });
require('../modules/media/browser-media-routes').registerBrowserMediaRoutes(app, { service: require('../modules/media/browser-media-registry').browserMedia, getToken: () => process.env.AASC_BROWSER_MEDIA_API_TOKEN });

// VRoid 页面地址只用于解析模型 ID；浏览器实际加载同源代理，避免 WebView 直接处理
// VRoid Hub 的临时重定向、CORS 和临时 URL 过期问题。模型二进制不进入 APK 或 Git。
app.get('/api/vrm/model', (req, res) => {
    try {
        if (typeof req.query.file === 'string' && req.query.file.trim()) {
            const model = createStaticMmdModelProfile(req.query.file.trim(), {
                version: typeof req.query.version === 'string' ? req.query.version.trim() : undefined,
                sha256: typeof req.query.sha256 === 'string' ? req.query.sha256.trim() : undefined
            });
            res.json({ status: 'success', model });
            return;
        }
        const sourceUrl = typeof req.query.url === 'string' && req.query.url.trim()
            ? req.query.url.trim()
            : DEFAULT_VROID_MODEL_URL;
        const profile = createVroidModelProfile(sourceUrl);
        res.json({ status: 'success', model: profile });
    } catch (error) {
        res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
    }
});

const matchesMmdIfNoneMatch = (header, etag) => String(header || '')
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === '*' || value === etag || value === `W/${etag}`);

const serveStaticMmdAsset = async (req, res, options = {}) => {
    if (Object.keys(req.query || {}).length > 0) {
        res.status(400).json({ status: 'error', message: 'MMD 静态资源不接受查询参数' });
        return false;
    }
    try {
        const version = options.version || STATIC_MMD_RELEASE.version;
        if (version !== STATIC_MMD_RELEASE.version) {
            res.status(404).json({ status: 'error', message: 'MMD 静态资源版本不存在' });
            return false;
        }
        const assetInfo = resolveStaticMmdAsset(options.relativePath);
        const etag = `"${assetInfo.sha256}"`;
        if (options.versioned) {
            res.setHeader('ETag', etag);
            res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
            if (matchesMmdIfNoneMatch(req.get('If-None-Match'), etag)) {
                res.status(304).end();
                return true;
            }
        } else {
            // 老版本 URL 不带资源版本，保持不缓存以免代码更新后复用过期内容。
            res.setHeader('Cache-Control', 'no-store');
        }
        const asset = await requestStaticMmdAsset({
            relativePath: assetInfo.path,
            releaseVersion: version,
            cacheDir: MMD_STATIC_CACHE_DIR
        });
        res.status(200);
        res.setHeader('Content-Type', asset.contentType);
        res.setHeader('Content-Length', String(asset.content.length));
        res.setHeader('ETag', etag);
        res.setHeader('X-AASC-MMD-Cache', asset.cacheHit ? 'HIT' : asset.cacheStored ? 'MISS' : 'BYPASS');
        res.setHeader('X-AASC-MMD-Source', 'static-miya-v1-ip-resolved');
        res.end(asset.content);
        return true;
    } catch (error) {
        res.status(error.statusCode || 502).json({ status: 'error', message: error.message });
        return false;
    }
};

app.get(/^\/api\/mmd\/static\/([a-f0-9]{64})\/(.+)$/u, async (req, res) => {
    await serveStaticMmdAsset(req, res, {
        version: req.params[0],
        relativePath: req.params[1],
        versioned: true
    });
});

app.get(/^\/api\/mmd\/static\/(.+)$/u, async (req, res) => {
    await serveStaticMmdAsset(req, res, {
        relativePath: req.params[0],
        versioned: false
    });
});

app.get('/api/mmd/resources', async (req, res) => {
    try {
        const resources = await loadPreferredMmdResources({
            modelRoot: path.join(PROJECT_ROOT, 'res', 'models')
        });
        res.json({ status: 'success', resources });
    } catch (error) {
        res.status(error.statusCode || 503).json({
            status: 'error',
            message: error.message
        });
    }
});

app.get('/api/vrm/model/static', async (req, res) => {
    const fileName = typeof req.query.file === 'string' ? req.query.file.trim() : '';
    try {
        const result = await requestStaticMmdModelStream({ fileName });
        const downloadedModel = await readModelStream(result.response);
        const model = decodeStaticMmdModel(downloadedModel, fileName);
        readGlbChunks(model);
        res.status(200);
        res.setHeader('Content-Type', 'model/gltf-binary');
        res.setHeader('Content-Length', String(model.length));
        res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        res.setHeader('X-AASC-VRM-Source', 'static-mmd-ip-resolved');
        res.end(model);
    } catch (error) {
        res.status(error.statusCode || 502).json({
            status: 'error',
            message: error.message,
            maxBytes: MAX_MODEL_BYTES
        });
    }
});

app.get('/api/vrm/model/file', async (req, res) => {
    const modelId = typeof req.query.modelId === 'string' ? req.query.modelId : '';
    const characterId = typeof req.query.characterId === 'string' ? req.query.characterId : '';
    const sourceUrl = characterId && modelId
        ? `https://hub.vroid.com/characters/${characterId}/models/${modelId}`
        : DEFAULT_VROID_MODEL_URL;
    try {
        const result = await requestVroidModelStream({ modelId, sourceUrl });
        const encryptedModel = await readModelStream(result.response);
        const model = restoreVroidPreviewMesh(
            unwrapVroidModelPayload(encryptedModel),
            result.sourceUrl
        );
        res.status(200);
        res.setHeader('Content-Type', 'model/gltf-binary');
        res.setHeader('Content-Length', String(model.length));
        res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=3600');
        res.setHeader('X-AASC-VRM-Source', 'vroid-optimized-preview-restored');
        res.end(model);
    } catch (error) {
        res.status(error.statusCode || 502).json({
            status: 'error',
            message: error.message,
            maxBytes: MAX_MODEL_BYTES
        });
    }
});

// 任务实例路由统一复用主服务 8081；未命中的请求继续交给后续静态资源和既有业务路由。
app.use((req, res, next) => {
    try {
        if (taskManager && taskManager.handleHttpRoute(req, res)) return;
        next();
    } catch (error) {
        next(error);
    }
});
// Chat2API 代理只监听服务器本机；控制端通过当前 HTTPS 主服务同源转发，避免浏览器拦截 HTTP 混合内容。
app.use('/api/chat2api-gateway/:instanceId', createChat2ApiGateway({ getTaskManager: () => taskManager }));

app.get('/', (req, res) => {
    res.redirect('/control');
});

app.get('/upload', (req, res) => {
    res.redirect('/control');
});

app.get('/control', (req, res) => {
    res.sendFile(path.join(CODE_ROOT, 'src', 'apps', 'web-mediacenter', 'ui', 'public', 'upload.html'));
});

app.get('/display', (req, res) => {
    res.sendFile(path.join(CODE_ROOT, 'src', 'apps', 'web-mediacenter', 'ui', 'public', 'display.html'));
});

async function sendServerReleaseManifest(req, res) {
    try {
        const manifest = await serverReleaseService.getManifest();
        res.json({ status: 'success', manifest });
    } catch (error) {
        res.status(500).json({ status: 'error', message: `读取服务器版本清单失败: ${error.message}` });
    }
}

app.get('/server', sendServerReleaseManifest);
app.get('/server/manifest', sendServerReleaseManifest);

app.get('/server/package', async (req, res) => {
    try {
        await serverReleaseService.streamPackage(res, req.query);
    } catch (error) {
        if (!res.headersSent) {
            res.status(error.statusCode || 500).json({ status: 'error', message: `读取服务器代码包失败: ${error.message}` });
        } else {
            res.destroy(error);
        }
    }
});
app.get('/server/dependencies', async (req, res) => {
    try {
        if (typeof req.query.task === 'string' && req.query.group === undefined) {
            await serverReleaseService.streamPackage(res, req.query, null, req.query.task);
            return;
        }
        if (typeof req.query.group !== 'string') {
            res.status(400).json({ status: 'error', message: '依赖下载必须指定group' }); return;
        }
        await serverReleaseService.streamPackage(res, req.query, req.query.group);
    } catch (error) {
        if (!res.headersSent) res.status(error.statusCode || 500).json({ status: 'error', message: error.message });
        else res.destroy(error);
    }
});


function parseMultipart(req) {
    return new Promise((resolve, reject) => {
        const contentType = req.headers['content-type'];
        if (!contentType || !contentType.startsWith('multipart/form-data')) {
            return reject(new Error('不是 multipart/form-data'));
        }
        
        const boundary = contentType.split('boundary=')[1];
        if (!boundary) {
            return reject(new Error('找不到 boundary'));
        }
        
        const MAX_UPLOAD_SIZE = 200 * 1024 * 1024;
        let totalSize = 0;
        const chunks = [];
        req.on('data', chunk => {
            totalSize += chunk.length;
            if (totalSize > MAX_UPLOAD_SIZE) {
                reject(new Error('上传文件大小超过限制(200MB)'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const buffer = Buffer.concat(chunks);
            chunks.length = 0;
            const boundaryBuffer = Buffer.from('--' + boundary);
            const result = { fields: {}, files: {} };
            
            let start = 0;
            while (start < buffer.length) {
                const boundaryIndex = buffer.indexOf(boundaryBuffer, start);
                if (boundaryIndex === -1) break;
                
                const nextBoundary = buffer.indexOf(boundaryBuffer, boundaryIndex + boundaryBuffer.length);
                if (nextBoundary === -1) break;
                
                const part = buffer.slice(boundaryIndex + boundaryBuffer.length + 2, nextBoundary - 2);
                const headerEnd = part.indexOf('\r\n\r\n');
                
                if (headerEnd !== -1) {
                    const headers = part.slice(0, headerEnd).toString();
                    const body = part.slice(headerEnd + 4);
                    
                    const nameMatch = headers.match(/name="([^"]+)"/);
                    const filenameMatch = headers.match(/filename="([^"]+)"/);
                    
                    if (nameMatch) {
                        const name = nameMatch[1];
                        if (filenameMatch) {
                            const filename = filenameMatch[1];
                            result.files[name] = {
                                filename: filename,
                                data: body,
                                contentType: headers.match(/Content-Type:\s*([^\r\n]+)/i)?.[1] || 'application/octet-stream'
                            };
                        } else {
                            result.fields[name] = body.toString().replace(/\r\n$/, '');
                        }
                    }
                }
                
                start = nextBoundary;
            }
            
            resolve(result);
        });
        req.on('error', reject);
    });
}

function requireMediaPath(value, label) {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${label}不能为空`);
    }
    return value;
}

function getRemoteMediaNode(nodeId) {
    const node = aascServerRegistry.get(nodeId);
    if (!node || node.nodeId === AASC_MAIN_NODE_ID || node.status !== 'online' || !node.url) {
        throw new Error(`AASC 子服务器不可用: ${nodeId}`);
    }
    return node;
}

function encodeRemoteMediaPath(filePath) {
    return String(filePath || '')
        .replace(/^\/+/, '')
        .split('/')
        .filter(Boolean)
        .map(segment => encodeURIComponent(segment))
        .join('/');
}

function copyRemoteMediaHeaders(remoteResponse, response) {
    const headers = [
        'content-type',
        'content-length',
        'content-range',
        'accept-ranges',
        'cache-control',
        'content-disposition',
        'etag',
        'last-modified'
    ];
    headers.forEach(header => {
        if (remoteResponse.headers[header] !== undefined) {
            response.setHeader(header, remoteResponse.headers[header]);
        }
    });
}

function requestRemoteHttp(node, target, options = {}) {
    const client = target.protocol === 'https:' ? https : http;
    const requestHeaders = { ...(options.headers || {}) };
    delete requestHeaders.connection;
    delete requestHeaders.host;
    return new Promise((resolve, reject) => {
        const remoteRequest = client.request({
            protocol: target.protocol,
            hostname: target.hostname,
            port: target.port || undefined,
            path: `${target.pathname}${target.search}`,
            method: options.method || 'GET',
            headers: requestHeaders,
            rejectUnauthorized: false
        }, resolve);
        remoteRequest.once('error', reject);
        remoteRequest.setTimeout(options.timeoutMs || 120000, () => {
            remoteRequest.destroy(new Error(`远程媒体请求超时: ${node.nodeId}`));
        });
        if (options.bodyStream) {
            options.bodyStream.pipe(remoteRequest);
        } else {
            remoteRequest.end();
        }
    });
}

async function proxyRemoteMediaUpload(req, res) {
    const node = getRemoteMediaNode(req.params.nodeId);
    const target = new URL(
        `/api/media-libraries/${encodeURIComponent(req.params.libraryId)}/upload`,
        `${node.url}/`
    );
    const remoteResponse = await requestRemoteHttp(node, target, {
        method: 'POST',
        headers: req.headers,
        bodyStream: req
    });
    res.status(remoteResponse.statusCode || 502);
    copyRemoteMediaHeaders(remoteResponse, res);
    remoteResponse.pipe(res);
}

async function proxyRemoteMediaFile(req, res) {
    let filePath;
    try {
        filePath = req.params[0] || '';
    } catch (error) {
        throw new Error(`远程媒体路径编码无效: ${error.message}`);
    }
    if (await serveQuarkDirectoryDownload(req, res, { nodeId: req.params.nodeId, libraryId: req.params.libraryId }, '/' + filePath.replace(/^\/+/, ''), quarkDirectoryDownloads)) return;
    const node = getRemoteMediaNode(req.params.nodeId);
    const encodedPath = encodeRemoteMediaPath(filePath);
    if (!encodedPath) {
        throw new Error('远程媒体文件路径不能为空');
    }
    const target = new URL(
        `/api/media-libraries/${encodeURIComponent(req.params.libraryId)}/proxy/${encodedPath}`,
        `${node.url}/`
    );
    for (const key of ['prepare', 'progress', 'thumbnail', 'download']) if (req.query[key] === '1') target.searchParams.set(key, '1');
    const remoteResponse = await requestRemoteHttp(node, target, {
        method: 'GET',
        headers: req.headers
    });
    res.status(remoteResponse.statusCode || 502);
    copyRemoteMediaHeaders(remoteResponse, res);
    remoteResponse.pipe(res);
}

const uploadMiddleware = multer({ 
    dest: HTTP_UPLOAD_TEMP_DIR,
    limits: { fileSize: 200 * 1024 * 1024 }
});

const visionUpload = multer({
    dest: HTTP_UPLOAD_TEMP_DIR,
    limits: { fileSize: 20 * 1024 * 1024 }
});

if (!fs.existsSync(HTTP_UPLOAD_TEMP_DIR)) {
    fs.mkdirSync(HTTP_UPLOAD_TEMP_DIR, { recursive: true });
}

function cleanupVisionTempFile(filePath) {
    if (!filePath) return;
    try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (error) {
        logError('视觉', `清理临时图片失败: ${error.message}`);
    }
}

function readVisionImageBase64(req) {
    if (req.file) {
        return fs.readFileSync(req.file.path, { encoding: 'base64' });
    }

    const imageBase64 = req.body?.imageBase64;
    if (typeof imageBase64 !== 'string' || !imageBase64.trim()) {
        const error = new Error('未收到图片文件或 imageBase64');
        error.code = 'VISION_INVALID_IMAGE';
        throw error;
    }
    return imageBase64.replace(/^data:[^;]+;base64,/, '');
}

// OCR 尺寸只作为显示端本地缩放提示，服务器限制范围以避免异常参数进入 WebSocket 链路。
function normalizeVisionShortSide(value) {
    if (value === undefined || value === null || String(value).trim() === '') return 0;
    const shortSide = Number(value);
    if (!Number.isInteger(shortSide) || (shortSide !== 0 && (shortSide < 256 || shortSide > 2048))) {
        const error = new Error('OCR 短边必须为 0 或 256..2048 的整数');
        error.code = 'VISION_INVALID_PARAM';
        throw error;
    }
    return shortSide;
}

function normalizeVisionModel(value) {
    const modelId = String(value || 'yolo11n').trim() || 'yolo11n';
    if (!YOLO_MODEL_IDS.includes(modelId)) {
        const error = new Error(`YOLO 模型必须是 ${YOLO_MODEL_IDS.join('、')} 之一`);
        error.code = 'VISION_INVALID_PARAM';
        throw error;
    }
    return modelId;
}

function getVisionRouteErrorStatus(error) {
    if (error?.code === 'VISION_INVALID_IMAGE') return 400;
    if (error?.code === 'VISION_INVALID_PARAM') return 400;
    if (error?.code === 'VISION_MODEL_NOT_FOUND') return 404;
    if (error?.code === 'VISION_TIMEOUT') return 504;
    if (error?.code === 'VISION_DISPLAY_OFFLINE') return 503;
    return 502;
}

async function handleVisionRoute(kind, req, res) {
    let tempPath = null;
    try {
        tempPath = req.file?.path || null;
        const imageBase64 = readVisionImageBase64(req);
        const shortSide = kind === 'ocr' ? normalizeVisionShortSide(req.body?.shortSide) : undefined;
        const modelId = kind === 'yolo' ? normalizeVisionModel(req.body?.model) : undefined;
        if (kind === 'yolo' && !modelManifestService.createManifest('vision').models.some((model) => model.id === modelId)) {
            const error = new Error(`服务器未准备 YOLO 模型: ${modelId}`);
            error.code = 'VISION_MODEL_NOT_FOUND';
            throw error;
        }
        const capabilityName = kind === 'ocr' ? 'ocrAvailable' : 'yolo11nAvailable';
        const preferredDisplayId = req.body?.displayId || req.body?.targetDisplay || null;
        const requestId = `vision-${kind}-${Date.now()}-${++pendingVisionRequestId}`;

        // 未显式指定手机端或显式指定 server-gpu 时，优先尝试本机自研 Vulkan 视觉执行器
        const localVision = (!preferredDisplayId || preferredDisplayId === LOCAL_GPU_ID)
            ? getDesktopVisionExecutor()
            : null;
        if (localVision && localVision.supports(kind, modelId)) {
            try {
                const result = await localVision.execute({ kind, imageBase64, modelId, shortSide, requestId });
                const payload = result && typeof result === 'object' ? result : { data: result };
                return res.json({
                    ...payload,
                    status: 'success',
                    displayId: LOCAL_GPU_ID,
                    requestId
                });
            } catch (localError) {
                logError('视觉', `本机 server-gpu ${kind.toUpperCase()} 执行失败: ${localError.message}`);
                if (preferredDisplayId === LOCAL_GPU_ID) {
                    return res.status(503).json({
                        status: 'error',
                        message: `本机 server-gpu ${kind.toUpperCase()} 不可用: ${localError.message}`
                    });
                }
            }
        } else if (preferredDisplayId === LOCAL_GPU_ID) {
            return res.status(503).json({
                status: 'error',
                message: `本机 server-gpu 不支持或未准备好 ${kind.toUpperCase()}`
            });
        }

        const display = findDisplayWithVision(capabilityName, preferredDisplayId, modelId);
        if (!display) {
            return res.status(503).json({
                status: 'error',
                message: preferredDisplayId
                    ? `目标显示端不在线或不支持 ${kind.toUpperCase()}`
                    : `没有支持 ${kind.toUpperCase()} 的显示端在线`
            });
        }

        const result = await sendVisionToDisplay(display, kind, imageBase64, requestId, { shortSide, modelId });
        const payload = result && typeof result === 'object' ? result : { data: result };
        return res.json({
            ...payload,
            status: 'success',
            displayId: display.id,
            requestId
        });
    } catch (error) {
        logError('视觉', `${kind.toUpperCase()} 路由失败: ${error.message}`);
        return res.status(getVisionRouteErrorStatus(error)).json({
            status: 'error',
            message: error.message
        });
    } finally {
        cleanupVisionTempFile(tempPath);
    }
}

function sendModelManifest(res, groupName) {
    try {
        return res.json(modelManifestService.createManifest(groupName));
    } catch (error) {
        logError('模型', `${groupName} 模型清单生成失败: ${error.message}`);
        return res.status(500).json({ status: 'error', message: '模型清单生成失败' });
    }
}

function modelDownloadErrorStatus(error) {
    if (error?.code === 'MODEL_INVALID_GROUP' || error?.code === 'MODEL_INVALID_ID' || error?.code === 'MODEL_INVALID_FILE'
        || error?.code === 'MODEL_MANIFEST_INVALID') {
        return 400;
    }
    if (error?.code === 'MODEL_NOT_FOUND') return 404;
    if (error?.code === 'MODEL_NOT_READY' || error?.code === 'MODEL_DOWNLOAD_BUSY') return 409;
    return 500;
}

function streamModelFile(res, filePath) {
    try {
        const stat = fs.statSync(filePath);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', stat.size);
        const stream = fs.createReadStream(filePath);
        stream.on('error', () => {
            if (!res.headersSent) {
                res.status(500).json({ status: 'error', message: '模型文件读取失败' });
            } else {
                res.end();
            }
        });
        res.on('close', () => stream.destroy());
        res.on('error', () => stream.destroy());
        return stream.pipe(res);
    } catch (error) {
        return res.status(404).json({ status: 'error', message: '模型文件不存在' });
    }
}

// 正式 APK 视觉模型只从服务器按需下载；服务器本身不加载或执行视觉模型。
app.get('/api/vision/model-manifest', (req, res) => sendModelManifest(res, 'vision'));
app.get('/api/vision/model/:modelId/:filename', (req, res) => {
    try {
        const filePath = modelManifestService.resolveFile('vision', req.params.modelId, req.params.filename);
        return streamModelFile(res, filePath);
    } catch (error) {
        return res.status(modelDownloadErrorStatus(error)).json({ status: 'error', message: error.message });
    }
});

// GTCRN 降噪模型与视觉模型使用相同的清单/hash/原子下载契约。
app.get('/api/speech-enhancement/model-manifest', (req, res) => sendModelManifest(res, 'speech-enhancement'));
app.get('/api/speech-enhancement/model/:filename', (req, res) => {
    try {
        const filePath = modelManifestService.resolveFile('speech-enhancement', 'gtcrn', req.params.filename);
        return streamModelFile(res, filePath);
    } catch (error) {
        return res.status(modelDownloadErrorStatus(error)).json({ status: 'error', message: error.message });
    }
});

// MNN-LLM 模型使用同一份 manifest/hash/原子下载契约；APK 只下载当前选择模型的文件。
app.get('/api/llm/model-manifest', (req, res) => {
    try {
        return res.json(llmModelManifestService.createManifest());
    } catch (error) {
        logError('模型', `LLM 模型清单生成失败: ${error.message}`);
        return res.status(500).json({ status: 'error', message: 'LLM 模型清单生成失败' });
    }
});
app.get('/api/llm/model/:modelId/:filename', (req, res) => {
    try {
        const source = llmModelManifestService.resolveDownload(
            req.params.modelId,
            req.params.filename
        );
        return streamModelFile(res, source.path);
    } catch (error) {
        return res.status(modelDownloadErrorStatus(error)).json({
            status: 'error',
            message: error.message
        });
    }
});

function writeLlmSse(res, event, payload) {
    if (res.writableEnded) return false;
    if (event) res.write(`event: ${event}\n`);
    const data = payload === '[DONE]' ? payload : JSON.stringify(payload);
    res.write(`data: ${data}\n\n`);
    return true;
}

function sendLlmHttpError(res, error, requestId = null) {
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    return res.status(statusCode).json(createOpenAiErrorBody(error, requestId));
}

function sendLlmGatewayUnavailable(req, res) {
    return sendLlmHttpError(
        res,
        createGatewayError('本地 LLM 网关服务未启动，请先启动 llm-server 任务', 'LLM_SERVER_NOT_RUNNING', 503)
    );
}

async function handleLlmHttpRequest(req, res, protocol) {
    let request;
    try {
        request = llmGatewayService.validateRequest(protocol, req.body, req.headers);
    } catch (error) {
        return sendLlmHttpError(res, error);
    }

    let started;
    try {
        started = llmGatewayService.startRequest(request, (text) => {
            if (!request.stream || res.writableEnded) return;
            if (protocol === 'chat.completions') {
                writeLlmSse(res, null, {
                    id: request.requestId,
                    object: 'chat.completion.chunk',
                    created: Math.floor(Date.now() / 1000),
                    model: request.requestedModelId || request.modelId,
                    choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
                });
                return;
            }
            writeLlmSse(res, 'response.output_text.delta', {
                type: 'response.output_text.delta',
                response_id: request.requestId,
                item_id: request.requestId,
                output_index: 0,
                content_index: 0,
                delta: text
            });
        });
    } catch (error) {
        return sendLlmHttpError(res, error, request.requestId);
    }

    if (request.stream) {
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        const cancelOnClose = () => {
            if (!res.writableEnded && !res.writableFinished) {
                llmGatewayService.cancel(
                    started.requestId,
                    createGatewayError('客户端已断开', 'LLM_CLIENT_DISCONNECTED', 499)
                );
            }
        };
        res.once('close', cancelOnClose);
        try {
            const result = await started.promise;
            if (protocol === 'chat.completions') {
                writeLlmSse(res, null, {
                    id: request.requestId,
                    object: 'chat.completion.chunk',
                    created: Math.floor(Date.now() / 1000),
                    model: request.requestedModelId || request.modelId,
                    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
                });
                const usageChunk = llmGatewayService.createChatUsageChunk(request, result);
                if (usageChunk) writeLlmSse(res, null, usageChunk);
                writeLlmSse(res, null, '[DONE]');
            } else {
                writeLlmSse(res, 'response.completed', {
                    type: 'response.completed',
                    response: llmGatewayService.createResponsesResponse(request, result)
                });
            }
        } catch (error) {
            writeLlmSse(res, 'error', createOpenAiErrorBody(error, request.requestId));
        } finally {
            res.removeListener('close', cancelOnClose);
            if (!res.writableEnded) res.end();
        }
        return;
    }

    try {
        const result = await started.promise;
        if (protocol === 'chat.completions') {
            return res.json(llmGatewayService.createChatResponse(request, result));
        }
        return res.json(llmGatewayService.createResponsesResponse(request, result));
    } catch (error) {
        return sendLlmHttpError(res, error, request.requestId);
    }
}

// /v1 的正式处理器由 llm-server 任务通过 TaskRouteRegistry 注册；固定路由只负责未启动时的明确错误。
app.get('/v1/models', sendLlmGatewayUnavailable);
app.post('/v1/chat/completions', sendLlmGatewayUnavailable);
app.post('/v1/responses', sendLlmGatewayUnavailable);
app.post('/v1/chat/responses', sendLlmGatewayUnavailable);

// 服务器仅负责接收图片并通过 WebSocket 转发到显示端，不在服务端加载或执行视觉模型。
app.post('/api/vision/ocr', visionUpload.single('image'), (req, res) => handleVisionRoute('ocr', req, res));
app.post('/api/vision/yolo', visionUpload.single('image'), (req, res) => handleVisionRoute('yolo', req, res));
app.get('/api/vision/status', (req, res) => {
    const displays = getDisplayList().map((display) => ({
        id: display.id,
        online: true,
        ocrAvailable: display.capabilities?.ocrAvailable === true,
        yolo11nAvailable: display.capabilities?.yolo11nAvailable === true,
        cpuStatus: display.cpuStatus || null
    }));
    const localVision = getDesktopVisionExecutor();
    const localStatus = localVision ? localVision.status() : null;
    const serverInference = Boolean(localStatus && (localStatus.yolo11nAvailable || localStatus.ocrAvailable));
    if (serverInference) {
        displays.unshift({
            id: LOCAL_GPU_ID,
            online: true,
            ocrAvailable: localStatus.ocrAvailable,
            yolo11nAvailable: localStatus.yolo11nAvailable,
            yoloModels: localStatus.yoloModels,
            backend: localStatus.backend,
            device: localStatus.device,
            ready: localStatus.ready,
            cpuStatus: null
        });
    }
    res.json({
        status: 'success',
        serverInference,
        routes: {
            ocr: '/api/vision/ocr',
            yolo: '/api/vision/yolo',
            modelManifest: '/api/vision/model-manifest'
        },
        displays
    });
});

app.post('/upload-file', uploadMiddleware.single('file'), async (req, res) => {
    try {
        const file = req.file;
        const displayId = req.body.displayId;
        
        if (!file) {
            return res.status(400).json({ status: 'error', message: '没有上传文件' });
        }
        
        if (!displayId) {
            fs.unlinkSync(file.path);
            return res.status(400).json({ status: 'error', message: '没有选择显示端' });
        }
        
        const uniqueName = `${Date.now()}_${file.originalname}`;
        const filePath = path.join(UPLOADS_DIR, uniqueName);
        
        fs.renameSync(file.path, filePath);
        
        const localIP = getLocalIP();
        const protocol = useHttps ? 'https' : 'http';
        const fileUrl = `${protocol}://${localIP}:${PORT}/uploads/${encodeURIComponent(uniqueName)}`;
        
        const mediaData = createUploadedMediaData({
            url: fileUrl,
            fileName: file.originalname,
            timestamp: Date.now()
        });
        
        currentMedia = mediaData;
        const displayData = displayClients.get(displayId);
        if (displayData) {
            displayData.state.currentMedia = mediaData;
            sendToDisplay(displayId, mediaData);
        }
        res.json({ status: 'success', message: '媒体已发送到显示端' });
    } catch (err) {
        if (req.file && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        logError('错误', `文件上传失败: ${err.message}`);
        res.status(500).json({ status: 'error', message: '文件上传失败: ' + err.message });
    }
});

app.get('/media-list', (req, res) => {
    try {
        const files = fs.readdirSync(UPLOADS_DIR);
        const localIP = getLocalIP();
        const protocol = useHttps ? 'https' : 'http';
        
        const mediaList = files
            .filter(f => !f.startsWith('.'))
            .map(f => {
                const stat = fs.statSync(path.join(UPLOADS_DIR, f));
                return {
                    name: f,
                    url: `${protocol}://${localIP}:${PORT}/uploads/${encodeURIComponent(f)}`,
                    mediaType: detectMediaType(f),
                    size: stat.size,
                    time: stat.mtime
                };
            })
            .sort((a, b) => b.time - a.time);
        
        res.json({ status: 'success', list: mediaList });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '获取列表失败' });
    }
});

app.delete('/media/:filename', (req, res) => {
    try {
        const filename = decodeURIComponent(req.params.filename);
        const filePath = path.join(UPLOADS_DIR, filename);
        
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            res.json({ status: 'success', message: '文件已删除' });
        } else {
            res.status(404).json({ status: 'error', message: '文件不存在' });
        }
    } catch (err) {
        res.status(500).json({ status: 'error', message: '删除失败' });
    }
});

app.post('/api/tts/generate', async (req, res) => {
    try {
        const { text, voice, speed } = req.body;
        
        if (!text) {
            return res.status(400).json({ status: 'error', message: 'text 不能为空' });
        }
        
        const audioPath = await generateTtsWithFallback(text, voice, speed);
        // qwen-chat仅表情输入是正常跳过，返回明确结果而不是构造不存在的音频URL。
        // 旧显示端只在success时加载audioUrl；独立skipped状态使其正常结束当前项，
        // 避免success加空URL让播放器等待一个永远不会到达的音频结束事件。
        if (audioPath === null) return res.json({ status: 'skipped', skipped: true, audioUrl: null, message: '无可朗读正文，已跳过' });
        const fileName = path.basename(audioPath);
        res.json({
            status: 'success',
            audioUrl: `/uploads/tts/${fileName}`,
            message: 'TTS生成成功'
        });
    } catch (err) {
        logError('TTS', `生成失败: ${err.message}`);
        res.status(500).json({ status: 'error', message: 'TTS生成失败: ' + err.message });
    }
});

app.get('/api/tts/config', (req, res) => {
    const ttsConfig = config.getTtsConfig();
    res.json({ 
        status: 'success', 
        serviceUrl: ttsConfig.serviceUrl,
        defaultVoice: ttsConfig.defaultVoice,
        defaultSpeed: ttsConfig.defaultSpeed,
        requestTimeoutMs: ttsConfig.requestTimeoutMs,
        extraTimeoutPerPending: ttsConfig.extraTimeoutPerPending,
        pendingRequests: ttsConfig.pendingRequests,
        maxErrorBytes: ttsConfig.maxErrorBytes
    });
});

app.post('/api/tts/config', (req, res) => {
    try {
        const { serviceUrl, defaultVoice, defaultSpeed, requestTimeoutMs, extraTimeoutPerPending, maxErrorBytes } = req.body;

        const ttsConfig = {};
        if (serviceUrl !== undefined) ttsConfig.serviceUrl = serviceUrl;
        if (defaultVoice !== undefined) ttsConfig.defaultVoice = defaultVoice;
        if (defaultSpeed !== undefined) ttsConfig.defaultSpeed = defaultSpeed;
        if (requestTimeoutMs !== undefined) ttsConfig.requestTimeoutMs = requestTimeoutMs;
        if (extraTimeoutPerPending !== undefined) ttsConfig.extraTimeoutPerPending = extraTimeoutPerPending;
        if (maxErrorBytes !== undefined) ttsConfig.maxErrorBytes = maxErrorBytes;
        
        config.setTtsConfig(ttsConfig);
        tts.init(config.getTtsConfig());
        syncWindowsTts();
        
        res.json({ status: 'success', message: 'TTS配置已更新' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '配置更新失败' });
    }
});

app.get('/api/config/localAsr', (req, res) => {
    const localAsrConfig = config.get('localAsr') || { enabled: false };
    res.json({ status: 'success', enabled: localAsrConfig.enabled });
});

app.post('/api/config/localAsr', (req, res) => {
    try {
        const { enabled } = req.body;
        config.set('localAsr', { enabled: !!enabled });
        res.json({ status: 'success', enabled: !!enabled });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '配置更新失败' });
    }
});

function getControlTheme() {
    return normalizeControlTheme(config.get('ui.controlTheme', 'dark'));
}

function getDisplayBackgroundGlowConfig() {
    return config.normalizeDisplayBackgroundGlowConfig(
        config.get('ui.displayBackgroundGlow'),
        config.getDefaultDisplayBackgroundGlowConfig()
    );
}

function broadcastDisplayBackgroundGlowConfig(displayBackgroundGlow = getDisplayBackgroundGlowConfig()) {
    const message = { type: 'displayBackgroundGlowConfig', config: displayBackgroundGlow };
    broadcastToControls(message);
    displayClients.forEach((_, displayId) => sendToDisplay(displayId, message));
}

// 两端共用同一配置入口；服务端规范化后持久化，并广播最终权威值。
function saveDisplayBackgroundGlowConfig(data, ws) {
    const currentConfig = getDisplayBackgroundGlowConfig();
    const validation = config.validateDisplayBackgroundGlowPayload(data.config, currentConfig);
    if (!validation.ok) {
        ws.send(JSON.stringify({
            type: 'displayBackgroundGlowConfigError',
            config: currentConfig,
            message: validation.message
        }));
        return;
    }

    try {
        if (!config.set('ui.displayBackgroundGlow', validation.config)) {
            logError('配置', '保存显示端背景光晕失败');
            ws.send(JSON.stringify({
                type: 'displayBackgroundGlowConfigError',
                config: getDisplayBackgroundGlowConfig(),
                message: '背景光晕配置保存失败'
            }));
            return;
        }
        broadcastDisplayBackgroundGlowConfig(validation.config);
        log('配置', `显示端背景光晕已更新：中心范围 ${validation.config.centerRange}%，扩散 ${validation.config.spread}%`);
    } catch (error) {
        logError('配置', `保存显示端背景光晕失败: ${error.message}`);
        ws.send(JSON.stringify({
            type: 'displayBackgroundGlowConfigError',
            config: getDisplayBackgroundGlowConfig(),
            message: '背景光晕配置保存失败'
        }));
    }
}

function getDisplayTtsBackgroundOpacity() {
    return config.normalizeTtsBackgroundOpacity(
        config.get('ui.displayTtsBackgroundOpacity'),
        config.getDefaultTtsBackgroundOpacity()
    );
}

// 服务端是字幕透明度唯一权威来源，控制端和在线显示端共用同一份规范化配置。
function broadcastDisplayTtsBackgroundOpacity(opacity = getDisplayTtsBackgroundOpacity()) {
    const message = { type: 'displayTtsBackgroundOpacityConfig', opacity };
    broadcastToControls(message);
    displayClients.forEach((_, displayId) => sendToDisplay(displayId, message));
}

// 控制端和显示端写入同一权威值；校验、持久化与失败回包只维护这一份流程。
function saveDisplayTtsBackgroundOpacity(data, ws) {
    const currentOpacity = getDisplayTtsBackgroundOpacity();
    const validation = config.validateTtsBackgroundOpacity(data.opacity);
    if (!validation.ok) {
        ws.send(JSON.stringify({
            type: 'displayTtsBackgroundOpacityConfigError',
            opacity: currentOpacity,
            message: validation.message
        }));
        return;
    }

    try {
        if (!config.set('ui.displayTtsBackgroundOpacity', validation.opacity)) {
            ws.send(JSON.stringify({
                type: 'displayTtsBackgroundOpacityConfigError',
                opacity: getDisplayTtsBackgroundOpacity(),
                message: 'TTS 背景透明度保存失败'
            }));
            return;
        }
        broadcastDisplayTtsBackgroundOpacity(validation.opacity);
        log('配置', `TTS 字幕背景透明度已更新为 ${Math.round(validation.opacity * 100)}%`);
    } catch (error) {
        logError('配置', `保存 TTS 字幕背景透明度失败: ${error.message}`);
        ws.send(JSON.stringify({
            type: 'displayTtsBackgroundOpacityConfigError',
            opacity: getDisplayTtsBackgroundOpacity(),
            message: 'TTS 背景透明度保存失败'
        }));
    }
}

function getServerPortConfig() {
    return config.normalizeServerPort(
        config.get('server.port', config.getDefaultServerPort()),
        config.getDefaultServerPort()
    );
}

// 监听端口变化会让当前页面 origin 失效，因此同时通知控制页和显示页迁移到新端口。
function broadcastServerPortConfig(message) {
    broadcastToControls(message);
    displayClients.forEach((_, displayId) => sendToDisplay(displayId, message));
}

function broadcastControlTheme(theme) {
    broadcastToControls({ type: 'controlThemeChanged', theme });
    displayClients.forEach((_, displayId) => {
        sendToDisplay(displayId, { type: 'controlThemeChanged', theme });
    });
}

// 主题只有服务端一份权威值；HTTP 控制端和显示端 WebSocket 共用校验与持久化入口。
function saveControlTheme(theme) {
    if (!isControlTheme(theme)) {
        return { ok: false, status: 400, message: 'theme 必须是已注册的控制端主题' };
    }
    try {
        if (!config.set('ui.controlTheme', theme)) {
            return { ok: false, status: 500, message: '主题配置保存失败' };
        }
        broadcastControlTheme(theme);
        return { ok: true, theme };
    } catch (error) {
        logError('配置', `保存主题失败: ${error.message}`);
        return { ok: false, status: 500, message: '主题配置保存失败' };
    }
}

function handleDisplayThemeConfig(data, ws) {
    const result = saveControlTheme(data.theme);
    if (result.ok) return;
    ws.send(JSON.stringify({
        type: 'controlThemeConfigError',
        theme: getControlTheme(),
        message: result.message
    }));
}

// 主题是服务端全局配置，控制端更新后同步通知全部在线控制端和显示端。
app.get('/api/config/controlTheme', (req, res) => {
    const theme = getControlTheme();
    res.json({ status: 'success', theme });
});

app.post('/api/config/controlTheme', (req, res) => {
    const result = saveControlTheme(req.body?.theme);
    if (!result.ok) return res.status(result.status).json({ status: 'error', message: result.message });
    return res.json({ status: 'success', theme: result.theme });
});

function isServerAsrEnabled() {
    return !ANDROID_NODE_POLICY.enabled && config.get('asr.serverEnabled', true) === true;
}

function isServerTtsEnabled() {
    return !ANDROID_NODE_POLICY.enabled && config.get('tts.serverEnabled', true) === true;
}

function getServerVoiceConfig() {
    return {
        asrEnabled: isServerAsrEnabled(),
        ttsEnabled: isServerTtsEnabled(),
        windowsTts: windowsTts?.status,
        asrDevice: config.get('asr.device', 'server'),
        ttsDevice: config.get('tts.device', 'server')
    };
}

function broadcastServerVoiceConfig() {
    broadcastToControls({
        type: 'serverVoiceChanged',
        ...getServerVoiceConfig()
    });
}

app.get('/api/config/serverVoice', (req, res) => {
    res.json({ status: 'success', ...getServerVoiceConfig() });
});

app.post('/api/config/serverVoice', (req, res) => {
    try {
        const body = req.body || {};
        const booleanFields = [
            ['asrEnabled', 'asr.serverEnabled'],
            ['ttsEnabled', 'tts.serverEnabled']
        ];
        for (const [field] of booleanFields) {
            if (body[field] !== undefined && typeof body[field] !== 'boolean') {
                return res.status(400).json({ status: 'error', message: `${field} 必须是布尔值` });
            }
        }

        const changedDevices = [];
        for (const [field, configKey] of booleanFields) {
            if (body[field] !== undefined) config.set(configKey, body[field]);
        }

        if (!isServerAsrEnabled() && config.get('asr.device', 'server') === 'server') {
            config.set('asr.device', 'display');
            changedDevices.push({ type: 'asrDeviceChanged', device: 'display' });
        }
        if (!isServerTtsEnabled() && config.get('tts.device', 'server') === 'server') {
            config.set('tts.device', 'display');
            changedDevices.push({ type: 'ttsDeviceChanged', device: 'display' });
        }

        if (isServerAsrEnabled()) asr.init(config.get('asr', {}));
        else asr.destroy();
        broadcastAsrOptions();
        if (body.ttsEnabled !== undefined) syncWindowsTts();
        for (const message of changedDevices) broadcastToControls(message);
        broadcastServerVoiceConfig();
        displayClients.forEach((_, displayId) => {
            sendToDisplay(displayId, {
                type: 'ttsConfig',
                device: config.get('tts.device', 'server'),
                localTtsEnabled: config.get('tts.device', 'server') === 'display'
            });
        });
        res.json({ status: 'success', ...getServerVoiceConfig() });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '服务器语音开关更新失败: ' + err.message });
    }
});

app.get('/api/config/asrDevice', (req, res) => {
    res.json({
        status: 'success',
        device: config.get('asr.device', 'server'),
        serverEnabled: isServerAsrEnabled()
    });
});

app.post('/api/config/asrDevice', (req, res) => {
    try {
        const { device } = req.body;
        if (device !== 'server' && device !== 'display') {
            return res.status(400).json({ status: 'error', message: 'device 必须是 server 或 display' });
        }
        if (device === 'server' && !isServerAsrEnabled()) {
            return res.status(409).json({ status: 'error', message: '服务器 ASR 已关闭，请先开启服务器语音识别' });
        }
        config.set('asr.device', device);
        broadcastAsrOptions();

        broadcastToControls({
            type: 'asrDeviceChanged',
            device
        });
        broadcastServerVoiceConfig();

        res.json({ status: 'success', device, serverEnabled: isServerAsrEnabled() });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '配置更新失败' });
    }
});

function getAsrOptions() {
    return {
        // 正式显示端不再提供语言切换，所有原生 ASR 固定使用中文提示。
        languageMode: 'zh',
        denoise: config.get('asr.denoise', false)
    };
}

function broadcastAsrOptions() {
    const options = getAsrOptions();
    displayClients.forEach((_, displayId) => {
        sendToDisplay(displayId, {
            type: 'asrConfig',
            device: config.get('asr.device', 'server'),
            localAsrEnabled: config.get('asr.device', 'server') === 'display',
            ...options
        });
    });
}

app.get('/api/config/asrOptions', (req, res) => {
    res.json({ status: 'success', ...getAsrOptions() });
});

app.post('/api/config/asrOptions', (req, res) => {
    const body = req.body || {};
    if (body.denoise !== undefined && typeof body.denoise !== 'boolean') {
        return res.status(400).json({ status: 'error', message: 'denoise 必须是布尔值' });
    }
    config.set('asr.languageMode', 'zh');
    if (body.denoise !== undefined) config.set('asr.denoise', body.denoise);
    config.saveConfig();
    broadcastAsrOptions();
    res.json({ status: 'success', ...getAsrOptions() });
});

// TTS 生成设备配置（server=服务端生成，display=显示端离线生成；显示端离线时回退服务端）
app.get('/api/config/ttsDevice', (req, res) => {
    const device = config.get('tts.device', 'server');
    res.json({ status: 'success', device, serverEnabled: isServerTtsEnabled() });
});

app.post('/api/config/ttsDevice', (req, res) => {
    try {
        const { device } = req.body;
        if (device !== 'server' && device !== 'display') {
            return res.status(400).json({ status: 'error', message: 'device 必须是 server 或 display' });
        }
        if (device === 'server' && !isServerTtsEnabled()) {
            return res.status(409).json({ status: 'error', message: '服务器 TTS 已关闭，请先开启服务器语音生成' });
        }
        config.set('tts.device', device);

        broadcastToControls({
            type: 'ttsDeviceChanged',
            device: device
        });

        displayClients.forEach((displayData, displayId) => {
            sendToDisplay(displayId, {
                type: 'ttsConfig',
                device: device,
                localTtsEnabled: device === 'display'
            });
        });
        broadcastServerVoiceConfig();

        res.json({ status: 'success', device, serverEnabled: isServerTtsEnabled() });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '配置更新失败' });
    }
});

// APK ASR/TTS CPU 大小核并发配置：服务器只保存大核/小核数量并广播，旧客户端忽略未知 cpuConfig。
app.get('/api/config/cpuAffinity', (req, res) => {
    res.json({
        status: 'success',
        cpuAffinity: config.getCpuAffinityConfig()
    });
});

app.post('/api/config/cpuAffinity', (req, res) => {
    try {
        const result = config.applyCpuAffinityConfigUpdate({
            body: req.body,
            broadcastToControls,
            broadcastCpuConfig: sendCpuConfigToAllDisplays
        });
        res.status(result.statusCode).json(result.body);
    } catch (err) {
        res.status(500).json({ status: 'error', message: 'CPU 配置更新失败' });
    }
});

app.get('/api/config/asrMode', (req, res) => {
    const mode = asr.getMode();
    res.json({ status: 'success', mode });
});

app.post('/api/config/asrMode', (req, res) => {
    try {
        const requestedMode = req.body.mode;
        if (!['gpu', 'embedded', 'isolated'].includes(requestedMode)) {
            return res.status(400).json({ status: 'error', message: 'ASR仅支持GPU模式' });
        }
        // 旧客户端仍可提交历史模式名，权威回包始终报告真实GPU执行模式。
        const mode = 'gpu';
        config.set('asr.mode', mode);

        const asrConfig = config.get('asr', {});
        asrConfig.mode = mode;
        if (isServerAsrEnabled()) asr.reset(asrConfig);

        log('语音', 'ASR使用GPU常驻进程');

        broadcastToControls({
            type: 'asrModeChanged',
            mode
        });

        res.json({ status: 'success', mode });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '模式切换失败: ' + err.message });
    }
});

app.get('/api/subservers', (req, res) => {
    const servers = subServerManager.getAllServers().map(s => s.toJSON());
    res.json({ status: 'success', servers });
});

app.post('/api/subservers', (req, res) => {
    try {
        const { id, url, name, maxDisplays, priority, enabled } = req.body;
        if (!id || !url) {
            return res.status(400).json({ status: 'error', message: 'id和url必填' });
        }
        const server = subServerManager.addServer(id, url, { name, maxDisplays, priority, enabled });
        config.set('subServers', subServerManager.saveToConfig());
        res.json({ status: 'success', server: server.toJSON() });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '添加子服务器失败' });
    }
});

app.delete('/api/subservers/:id', (req, res) => {
    const removed = subServerManager.removeServer(req.params.id);
    config.set('subServers', subServerManager.saveToConfig());
    res.json({ status: removed ? 'success' : 'error', message: removed ? '已删除' : '服务器不存在' });
});

app.get('/api/subservers/health', async (req, res) => {
    const summary = await subServerManager.checkAllHealth();
    res.json({ status: 'success', ...summary });
});

app.get('/api/aasc/servers', (req, res) => {
    try {
        res.json({ status: 'success', servers: getAascServerSnapshots() });
    } catch (error) {
        res.status(500).json({ status: 'error', message: `读取 AASC 服务器列表失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/register', (req, res) => {
    try {
        const server = aascServerRegistry.register(req.body || {});
        res.json({
            status: 'success',
            server,
            heartbeatTimeoutMs: AASC_HEARTBEAT_TIMEOUT_MS
        });
    } catch (error) {
        res.status(400).json({ status: 'error', message: `服务器注册失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/:nodeId/heartbeat', (req, res) => {
    try {
        const server = aascServerRegistry.heartbeat(req.params.nodeId, req.body || {});
        if (!server) {
            return res.status(404).json({ status: 'error', message: '服务器节点不存在' });
        }
        res.json({ status: 'success', server });
    } catch (error) {
        res.status(400).json({ status: 'error', message: `服务器心跳失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/:nodeId/request', async (req, res) => {
    const { type, command, payload, timeoutMs } = req.body || {};
    const requestType = type || command;
    if (typeof requestType !== 'string' || requestType.trim() === '') {
        return res.status(400).json({ status: 'error', message: 'type 或 command 必填' });
    }

    try {
        // 当前主节点没有远程WebSocket句柄，只为SAF白名单动作复用同一处理器。
        const localSafHandler = AASC_ROLE === 'main' && req.params.nodeId === AASC_MAIN_NODE_ID
            ? androidSafControl.handlers.get(requestType.trim()) : null;
        const result = localSafHandler
            ? await localSafHandler(payload || {})
            : await aascServerRegistry.request(req.params.nodeId, requestType.trim(), payload || {}, timeoutMs);
        res.json({ status: 'success', result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `AASC 节点请求失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/update-all', async (req, res) => {
    try {
        const summary = await updateAllAascSubservers();
        const message = summary.total === 0
            ? '暂无在线子服务器可更新'
            : `已下发 ${summary.accepted}/${summary.total} 台子服务器更新`;
        res.json({ status: 'success', message, ...summary });
    } catch (error) {
        res.status(500).json({ status: 'error', message: `批量重载子服务器失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/force-update-all', async (req, res) => {
    try {
        const summary = await updateAllAascSubservers({ force: true });
        const message = summary.total === 0
            ? '暂无在线子服务器可强制更新'
            : `已下发 ${summary.accepted}/${summary.total} 台子服务器强制更新`;
        res.json({ status: 'success', message, ...summary });
    } catch (error) {
        res.status(500).json({ status: 'error', message: `强制更新子服务器失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/:nodeId/media-libraries', async (req, res) => {
    try {
        const result = await requestRemoteMediaLibrary({
            registry: aascServerRegistry,
            nodeId: req.params.nodeId,
            command: 'media.library.add',
            payload: req.body || {}
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `添加远程媒体库失败: ${error.message}` });
    }
});

app.put('/api/aasc/servers/:nodeId/media-libraries/:libraryId', async (req, res) => {
    try {
        const result = await requestRemoteMediaLibrary({
            registry: aascServerRegistry,
            nodeId: req.params.nodeId,
            command: 'media.library.update',
            payload: {
                id: req.params.libraryId,
                name: req.body?.name,
                readonly: req.body?.readonly,
                isDefault: req.body?.isDefault,
                rootPath: req.body?.rootPath
            }
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `更新远程媒体库失败: ${error.message}` });
    }
});

app.delete('/api/aasc/servers/:nodeId/media-libraries/:libraryId', async (req, res) => {
    try {
        const result = await requestRemoteMediaLibrary({
            registry: aascServerRegistry,
            nodeId: req.params.nodeId,
            command: 'media.library.remove',
            payload: { id: req.params.libraryId }
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `删除远程媒体库失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/:nodeId/media-libraries/:libraryId/upload', (req, res) => {
    proxyRemoteMediaUpload(req, res).catch(error => {
        if (!res.headersSent) {
            res.status(502).json({ status: 'error', message: `上传到远程媒体库失败: ${error.message}` });
        } else {
            res.end();
        }
    });
});

app.delete('/api/aasc/servers/:nodeId/media-libraries/:libraryId/file', async (req, res) => {
    try {
        const filePath = requireMediaPath(req.query.path, '文件路径');
        const result = await requestRemoteMediaLibrary({
            registry: aascServerRegistry,
            nodeId: req.params.nodeId,
            command: 'media.library.delete-file',
            payload: { id: req.params.libraryId, path: filePath }
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `删除远程文件失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/:nodeId/media-libraries/:libraryId/folder', async (req, res) => {
    try {
        if (!req.body?.name) {
            return res.status(400).json({ status: 'error', message: '文件夹名称不能为空' });
        }
        const result = await requestRemoteMediaLibrary({
            registry: aascServerRegistry,
            nodeId: req.params.nodeId,
            command: 'media.library.create-folder',
            payload: {
                id: req.params.libraryId,
                path: req.body.path || '/',
                name: req.body.name
            }
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `创建远程文件夹失败: ${error.message}` });
    }
});

app.delete('/api/aasc/servers/:nodeId/media-libraries/:libraryId/folder', async (req, res) => {
    try {
        const folderPath = requireMediaPath(req.query.path, '文件夹路径');
        const result = await requestRemoteMediaLibrary({
            registry: aascServerRegistry,
            nodeId: req.params.nodeId,
            command: 'media.library.delete-folder',
            payload: { id: req.params.libraryId, path: folderPath }
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `删除远程文件夹失败: ${error.message}` });
    }
});

app.post('/api/aasc/servers/:nodeId/media-libraries/:libraryId/set-default', async (req, res) => {
    try {
        const result = await requestRemoteMediaLibrary({
            registry: aascServerRegistry,
            nodeId: req.params.nodeId,
            command: 'media.library.set-default',
            payload: { id: req.params.libraryId }
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: `设置远程默认媒体库失败: ${error.message}` });
    }
});

app.get('/api/aasc/servers/:nodeId/media-libraries/:libraryId/proxy/*', (req, res) => {
    proxyRemoteMediaFile(req, res).catch(error => {
        if (!res.headersSent) {
            res.status(502).json({ status: 'error', message: `读取远程媒体失败: ${error.message}` });
        } else {
            res.end();
        }
    });
});

app.get('/api/aasc/media-index', async (req, res) => {
    try {
        const requestedPath = typeof req.query.path === 'string' ? req.query.path : '/';
        const index = req.query.scope === 'local'
            ? await aascMediaIndexService.buildLocalIndex(requestedPath)
            : await aascMediaIndexService.buildNetworkIndex(requestedPath);
        await attachQuarkDownloadedState(index);
        res.json({ status: 'success', index });
    } catch (error) {
        res.status(500).json({ status: 'error', message: `读取 AASC 媒体索引失败: ${error.message}` });
    }
});

// ASR 音频通常只有几秒钟，直接保存在内存中即可避免每次识别都创建临时文件。
// 10MB 限制用于防止异常请求占用过多服务端内存；历史 ASR 临时目录仍由后台清理器负责兜底清理。
const ASR_MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const asrUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: ASR_MAX_AUDIO_BYTES }
});

function parseAsrUpload(req, res, next) {
    asrUpload.single('audio')(req, res, (error) => {
        if (!error) {
            return next();
        }

        const isFileTooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
        const statusCode = isFileTooLarge ? 413 : 400;
        const message = isFileTooLarge
            ? `音频文件不能超过 ${Math.floor(ASR_MAX_AUDIO_BYTES / 1024 / 1024)}MB`
            : `音频上传失败: ${error.message}`;
        return res.status(statusCode).json({ status: 'error', message });
    });
}

function cleanupTempFile(filePath) {
    if (!filePath) {
        return;
    }

    try {
        if (fs.existsSync(filePath)) {
            const stat = fs.statSync(filePath);
            const size = stat.size;
            log('语音', `清理ASR临时文件: ${path.basename(filePath)} (${formatFileSize(size)})`);
            fs.unlinkSync(filePath);
        }
    } catch (error) {
        logError('语音', `清理ASR临时文件失败: ${error.message}`);
    }
}

app.get('/api/asr/status', (req, res) => {
    const device = config.get('asr.device', 'server');
    const ready = asrExecutorRouter.candidates().length > 0;
    res.json({
        status: 'success',
        ready,
        device,
        serverEnabled: isServerAsrEnabled(),
        mode: asr.getMode(),
        gpu: device === 'server' ? asr.snapshot() : null,
        isolatedProcessEnabled: config.get('asr.isolateProcess.enabled', false)
    });
});

// ASR 模型文件下载（Android 原生识别引擎按需拉取；filename 白名单防路径穿越）
const ASR_MODEL_DIR = path.join(RES_DIR, 'models', 'sensevoice');
const ASR_MODEL_FILES = [
    'model.int8.onnx',
    'model.int8.onnx.sha256',
    'tokens.txt',
    'tokens.txt.sha256'
];

app.get('/api/asr/model/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!ASR_MODEL_FILES.includes(filename)) {
        return res.status(400).json({ status: 'error', message: '非法文件名' });
    }
    const filePath = path.join(ASR_MODEL_DIR, filename);
    if (!fs.existsSync(filePath)) {
        return res.status(404).json({ status: 'error', message: '模型文件不存在' });
    }
    res.setHeader(
        'Content-Type',
        filename.endsWith('.txt') || filename.endsWith('.sha256')
            ? 'text/plain; charset=utf-8'
            : 'application/octet-stream'
    );
    res.setHeader('Content-Length', fs.statSync(filePath).size);
    const stream = fs.createReadStream(filePath);
    // 读流出错或客户端中途断开时销毁流，避免未处理的 'error' 事件崩溃整个服务器进程
    stream.on('error', () => {
        if (!res.headersSent) {
            res.status(500).json({ status: 'error', message: '模型文件读取失败' });
        } else {
            res.end();
        }
    });
    res.on('close', () => stream.destroy());
    // 响应对象出错（如连接被 RST 中断）时同样销毁读流，避免悬空连接
    res.on('error', () => stream.destroy());
    stream.pipe(res);
});

// 声纹模型文件下载（Android 原生声纹识别按需拉取；filename 白名单防路径穿越）
const VOICEPRINT_MODEL_DIR = path.join(RES_DIR, 'models', 'voiceprint');
const VOICEPRINT_MODEL_FILES = [
    '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx',
    'pyannote_segmentation_3_0_int8.onnx'
];

app.get('/api/voiceprint/model/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!VOICEPRINT_MODEL_FILES.includes(filename)) {
        return res.status(400).json({ status: 'error', message: '非法文件名' });
    }
    const filePath = path.join(VOICEPRINT_MODEL_DIR, filename);
    if (!fs.existsSync(filePath)) {
        return res.status(404).json({ status: 'error', message: '声纹模型文件不存在' });
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', fs.statSync(filePath).size);
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
        if (!res.headersSent) {
            res.status(500).json({ status: 'error', message: '模型文件读取失败' });
        } else {
            res.end();
        }
    });
    res.on('close', () => stream.destroy());
    res.on('error', () => stream.destroy());
    stream.pipe(res);
});

// TTS 嵌入式模型文件下载（Android 原生离线语音合成按需拉取；filename 白名单防路径穿越）
const TTS_MODEL_DIR = path.join(RES_DIR, 'models', 'tts');
const TTS_MODEL_FILES = [
    '2052.INI', 'MSTTSLocEnUS.dat', 'MSTTSLocZhCN.dat', 'MSTTSLocZhCN.ini',
    'Tokens.xml', 'ZhCN.address.dat', 'ZhCN.message.dat', 'ZhCN.mixlingual.dat',
    'ZhCN.name.dat', 'am_v5_decoder.bin', 'am_v5_encoder.bin',
    'device_vocoder_v6_streaming.bin', 'phones.txt', 'punc.txt',
    'weights.bin', 'weights-manifest.json', 'manifest.json'
];

// 模型清单（APK 按此清单逐文件下载并校验 SHA-256）
app.get('/api/tts/model-manifest', (req, res) => {
    const manifestPath = path.join(TTS_MODEL_DIR, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
        return res.status(404).json({ status: 'error', message: '模型清单不存在' });
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', fs.statSync(manifestPath).size);
    fs.createReadStream(manifestPath).pipe(res);
});

app.get('/api/tts/model/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!TTS_MODEL_FILES.includes(filename)) {
        return res.status(400).json({ status: 'error', message: '非法文件名' });
    }
    const filePath = path.join(TTS_MODEL_DIR, filename);
    if (!fs.existsSync(filePath)) {
        return res.status(404).json({ status: 'error', message: 'TTS 模型文件不存在' });
    }
    const isJson = filename.endsWith('.json') || filename.endsWith('.xml') || filename.endsWith('.ini') || filename.endsWith('.txt');
    res.setHeader('Content-Type', isJson ? 'application/json; charset=utf-8' : 'application/octet-stream');
    res.setHeader('Content-Length', fs.statSync(filePath).size);
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
        if (!res.headersSent) {
            res.status(500).json({ status: 'error', message: '文件读取失败' });
        } else {
            res.end();
        }
    });
    res.on('close', () => stream.destroy());
    res.on('error', () => stream.destroy());
    stream.pipe(res);
});

// 声纹识别配置（GET 返回当前配置；POST 更新配置并广播给所有显示端）
app.get('/api/voiceprint/config', (req, res) => {
    res.json({
        status: 'success',
        enabled: config.get('voiceprint.enabled', true),
        extraction: config.get('voiceprint.extraction', 'server'),
        threshold: config.get('voiceprint.threshold', 0.3),
        multiSpeaker: config.get('voiceprint.multiSpeaker', true),
        multiMode: config.get('voiceprint.multiMode', 'fast'),
        speakerCount: config.get('voiceprint.speakerCount', 'AUTO'),
        pauseRecordingDuringPlayback: config.get('voiceprint.pauseRecordingDuringPlayback', true),
        acceptVoiceInputDuringTtsWithoutVoiceprint: config.get('voiceprint.acceptVoiceInputDuringTtsWithoutVoiceprint', false) === true,
        ...getGlobalVoiceVadConfig(),
        asrResultDetailLog: config.get('voiceprint.asrResultDetailLog', true),
        denoise: config.get('asr.denoise', false)
    });
});

app.post('/api/voiceprint/config', (req, res) => {
    const {
        enabled,
        extraction,
        threshold,
        multiSpeaker,
        multiMode,
        speakerCount,
        denoise,
        pauseRecordingDuringPlayback,
        acceptVoiceInputDuringTtsWithoutVoiceprint,
        asrResultDetailLog,
        vadSilenceDurationMs,
        vadMinSpeechDurationMs
    } = req.body || {};
    if (extraction !== undefined && !['server', 'display'].includes(extraction)) {
        return res.status(400).json({ status: 'error', message: 'extraction 只能是 server 或 display' });
    }
    if (threshold !== undefined && (typeof threshold !== 'number' || threshold <= 0 || threshold > 1)) {
        return res.status(400).json({ status: 'error', message: 'threshold 必须是 (0,1] 的数值' });
    }
    if (denoise !== undefined && typeof denoise !== 'boolean') {
        return res.status(400).json({ status: 'error', message: 'denoise 必须是布尔值' });
    }
    if (pauseRecordingDuringPlayback !== undefined && typeof pauseRecordingDuringPlayback !== 'boolean') {
        return res.status(400).json({ status: 'error', message: 'pauseRecordingDuringPlayback 必须是布尔值' });
    }
    if (acceptVoiceInputDuringTtsWithoutVoiceprint !== undefined
        && typeof acceptVoiceInputDuringTtsWithoutVoiceprint !== 'boolean') {
        return res.status(400).json({ status: 'error', message: 'acceptVoiceInputDuringTtsWithoutVoiceprint 必须是布尔值' });
    }
    if (asrResultDetailLog !== undefined && typeof asrResultDetailLog !== 'boolean') {
        return res.status(400).json({ status: 'error', message: 'asrResultDetailLog 必须是布尔值' });
    }
    const currentGlobalVoiceVadConfig = getGlobalVoiceVadConfig();
    if (multiMode !== undefined && multiMode !== 'fast') {
        return res.status(400).json({ status: 'error', message: 'multiMode 只能是 fast' });
    }
    const normalizedSpeakerCount = speakerCount === undefined
        ? config.get('voiceprint.speakerCount', 'AUTO')
        : String(speakerCount).trim().toUpperCase();
    if (normalizedSpeakerCount !== 'AUTO' && !/^[1-5]$/.test(normalizedSpeakerCount)) {
        return res.status(400).json({ status: 'error', message: 'speakerCount 必须是 AUTO 或 1-5' });
    }
    if (enabled !== undefined) config.set('voiceprint.enabled', !!enabled);
    if (extraction !== undefined) config.set('voiceprint.extraction', extraction);
    if (threshold !== undefined) config.set('voiceprint.threshold', threshold);
    if (multiSpeaker !== undefined) config.set('voiceprint.multiSpeaker', !!multiSpeaker);
    config.set('voiceprint.multiMode', multiMode || config.get('voiceprint.multiMode', 'fast'));
    config.set('voiceprint.speakerCount', normalizedSpeakerCount);
    if (denoise !== undefined) config.set('asr.denoise', denoise);
    if (pauseRecordingDuringPlayback !== undefined) {
        config.set('voiceprint.pauseRecordingDuringPlayback', pauseRecordingDuringPlayback);
    }
    if (acceptVoiceInputDuringTtsWithoutVoiceprint !== undefined) {
        config.set(
            'voiceprint.acceptVoiceInputDuringTtsWithoutVoiceprint',
            acceptVoiceInputDuringTtsWithoutVoiceprint
        );
    }
    if (asrResultDetailLog !== undefined) {
        config.set('voiceprint.asrResultDetailLog', asrResultDetailLog);
    }
    if (vadSilenceDurationMs !== undefined) {
        config.set(
            'voiceprint.vadSilenceDurationMs',
            normalizeVadDuration(vadSilenceDurationMs, currentGlobalVoiceVadConfig.vadSilenceDurationMs)
        );
    }
    if (vadMinSpeechDurationMs !== undefined) {
        config.set(
            'voiceprint.vadMinSpeechDurationMs',
            normalizeVadDuration(vadMinSpeechDurationMs, currentGlobalVoiceVadConfig.vadMinSpeechDurationMs)
        );
    }
    config.saveConfig();
    // 广播给所有显示端，display.html 收到后 nativeBridge.voiceprintConfigure 重载引擎
    displayClients.forEach((displayData, displayId) => {
        sendToDisplay(displayId, {
            type: 'voiceprintConfig',
            enabled: config.get('voiceprint.enabled', true),
            extraction: config.get('voiceprint.extraction', 'server'),
            threshold: config.get('voiceprint.threshold', 0.3),
            multiSpeaker: config.get('voiceprint.multiSpeaker', true),
            multiMode: config.get('voiceprint.multiMode', 'fast'),
            speakerCount: config.get('voiceprint.speakerCount', 'AUTO'),
            pauseRecordingDuringPlayback: config.get('voiceprint.pauseRecordingDuringPlayback', true),
            ...getGlobalVoiceVadConfig(),
            asrResultDetailLog: config.get('voiceprint.asrResultDetailLog', true),
            denoise: config.get('asr.denoise', false)
        });
    });
    // 普通 ASR 与声纹流程共享同一降噪状态，配置从声纹面板修改后立即同步。
    broadcastAsrOptions();
    res.json({ status: 'success', message: '声纹配置已更新' });
});

// 修复模式配置：读取时只返回密码状态，避免控制端获取明文密码。
app.get('/api/repair-mode/config', (req, res) => {
    const publicConfig = createPublicRepairModeConfig(
        config.get('repairMode', {}),
        aiRoles.list()
    );
    res.json({ status: 'success', ...publicConfig });
});

// 修复模式配置：空密码输入表示保持原密码，只有明确勾选清空才会停用修复模式。
app.post('/api/repair-mode/config', (req, res) => {
    const result = updateRepairModeConfig({
        body: req.body,
        currentConfig: config.get('repairMode', {}),
        roles: aiRoles.list()
    });
    if (!result.ok) {
        return res.status(400).json({ status: 'error', message: result.message });
    }

    config.set('repairMode.password', result.value.password);
    config.set('repairMode.role', result.value.role);
    config.saveConfig();
    broadcastToControls({ type: 'repairModeConfig', ...result.publicConfig });
    res.json({ status: 'success', message: '修复模式配置已更新', ...result.publicConfig });
});

// 声纹库：读取权威库（APK 同步用）
app.get('/api/voiceprint/db', (req, res) => {
    const db = voiceprintStore.getDb();
    res.json({ status: 'success', ...db });
});

// 声纹库：删除某人声纹
app.post('/api/voiceprint/remove', (req, res) => {
    const name = req.body && req.body.name;
    if (!name || typeof name !== 'string') {
        return res.status(400).json({ status: 'error', message: '缺少 name' });
    }
    const removed = voiceprintStore.remove(name);
    if (!removed) {
        return res.status(404).json({ status: 'error', message: '声纹不存在' });
    }
    res.json({ status: 'success', message: '已删除' });
});

// 声纹注册：控制端上传 audio+name；按 voiceprint.extraction 分派 server 本地提取 / display 中转 APK
const voiceprintUpload = multer({ dest: VOICEPRINT_TEMP_DIR });
const voiceprintService = require('../modules/voiceprint/voiceprint-service');
const { createAsrExecutorRouter, matchEmbedding } = require('../modules/asr/asr-executor-router');
const asrExecutorRouter = createAsrExecutorRouter({
    displays: displayClients, enabled: display => gpuInferenceConfig.isEnabled(display),
    prefer: () => config.get('asr.device', 'server'),
    requiresVoiceprint: context => context.localTextInputRequireVoiceprint !== false && config.get('voiceprint.enabled', false) === true,
    server: {
        ready: () => isServerAsrEnabled() && asr.isReady(),
        async recognize(audio, context, useVoiceprint) {
            const requestId = 'asr-server-' + Date.now() + '-' + (++pendingAsrRequestId);
            const started = process.hrtime.bigint();
            const text = normalizeAsrText(await asr.recognize(audio));
            const result = { text, ...getAsrTimingPayload({}, getProcessElapsedMs(started)) };
            if (useVoiceprint && text) {
                const voiceprintStarted = process.hrtime.bigint();
                const embedding = await voiceprintService.extractEmbedding(audio);
                Object.assign(result, matchEmbedding(embedding, voiceprintStore.getDb().speakers,
                    config.get('voiceprint.threshold', 0.3)), { voiceprintElapsedMs: getProcessElapsedMs(voiceprintStarted) });
            }
            // 与显示端 WS asrResult 共用同一格式化函数与详细日志开关，便于排查服务端声纹匹配结果。
            const logMessage = formatAsrResultLog(
                { requestId, ...result },
                config.get('voiceprint.asrResultDetailLog', true)
            );
            log('语音', logMessage, {
                displayId: context?.displayId || undefined,
                source: 'server:server-gpu',
                scope: 'single'
            });
            return result;
        }
    },
    async executeDisplay(target, audio, context, signal) {
        const requestId = 'asr-' + Date.now() + '-' + (++pendingAsrRequestId);
        const durationMs = audioDurationMs(audio, context);
        const recognize = () => {
            const stillAvailable = asrExecutorRouter.candidates(context).some(candidate => candidate.id === target.id
                && candidate.display?.ws === target.display.ws);
            if (!stillAvailable) throw Object.assign(new Error('语音执行设备已关闭或未就绪'), { statusCode: 503 });
            return sendAudioToDisplayAsr({ id: target.id, ws: target.display.ws }, audio.toString('base64'), requestId,
                { ...context, localTextInputRequireVoiceprint: target.needVoiceprint });
        };
        const result = durationMs !== null && durationMs >= getAsrLongQueueConfig().thresholdSeconds * 1000
            ? await displayAsrLongQueue.enqueue(target.id, recognize, signal) : await recognize();
        if (result?.error) throw new Error(result.error);
        return result;
    }
});

let pendingVoiceprintExtracts = new Map();   // requestId -> {resolve, reject, timer}
let pendingVoiceprintRequestId = 0;

app.post('/api/voiceprint/register', voiceprintUpload.single('audio'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ status: 'error', message: '未收到音频文件' });
        const name = (req.body && req.body.name || '').trim();
        if (!name) {
            cleanupTempFile(req.file.path);
            return res.status(400).json({ status: 'error', message: '缺少名字' });
        }
        const extraction = config.get('voiceprint.extraction', 'server');
        let embedding;
        if (extraction === 'server') {
            // server 模式：本地懒加载 SpeakerEmbeddingExtractor 提取
            try {
                embedding = await voiceprintService.extractEmbedding(req.file.path);
            } catch (e) {
                cleanupTempFile(req.file.path);
                return res.status(500).json({ status: 'error', message: '声纹提取失败: ' + e.message });
            }
        } else {
            // display 模式：中转在线 APK 提取（WS 下行 voiceprintExtract，回传由 Task 5 处理）
            const display = findDisplayWithVoiceprint();
            if (!display) {
                cleanupTempFile(req.file.path);
                return res.status(503).json({ status: 'error', message: '没有支持声纹的显示端在线' });
            }
            const audioBase64 = fs.readFileSync(req.file.path, { encoding: 'base64' });
            cleanupTempFile(req.file.path);
            const requestId = 'vp-' + Date.now() + '-' + (++pendingVoiceprintRequestId);
            embedding = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    pendingVoiceprintExtracts.delete(requestId);
                    reject(new Error('显示端声纹提取超时'));
                }, 60000);
                pendingVoiceprintExtracts.set(requestId, {
                    displayId: display.id,
                    resolve,
                    reject,
                    timer
                });
                try {
                    const sent = sendToDisplay(display.id, { type: 'voiceprintExtract', requestId, audioBase64 });
                    // sendToDisplay 返回 false 表示 ws 未 OPEN（显示端在 find 与 send 之间已断开），
                    // 立即失败，避免白白等满 30s 超时
                    if (!sent) {
                        clearTimeout(timer);
                        pendingVoiceprintExtracts.delete(requestId);
                        reject(new Error('显示端已离线，声纹提取失败'));
                    }
                } catch (err) {
                    clearTimeout(timer);
                    pendingVoiceprintExtracts.delete(requestId);
                    reject(new Error('发送提取请求失败: ' + err.message));
                }
            });
        }
        // 无论 server/display 模式，提取完成后都清理上传的临时音频（display 模式已提前清理，这里重复调用无害）
        cleanupTempFile(req.file.path);
        voiceprintStore.add(name, embedding);
        res.json({ status: 'success', message: `已注册 ${name} 的声纹`, name, dim: embedding.length });
    } catch (e) {
        if (req.file && req.file.path) cleanupTempFile(req.file.path);
        res.status(500).json({ status: 'error', message: '注册失败: ' + e.message });
    }
});

function getAsrRequestContext(req) {
    const headerDisplayId = req.headers?.['x-aasc-display-id'];
    // 新版 Node 将服务器确认的 ID 放在请求头；表单字段仅作为旧客户端兼容回退。
    const displayId = String(headerDisplayId || req.body?.displayId || '').trim();
    const displayKind = String(req.headers?.['x-aasc-display-kind'] || '').trim().toLowerCase();
    const speechStartAt = Number(req.body?.speechStartAt);
    const speechEndAt = Number(req.body?.speechEndAt);
    const textInputClientFlag = String(req.body?.textInputClient || '').toLowerCase() === 'true';
    const requestedTextInputMode = String(req.body?.localTextInputMode || '').trim().toLowerCase();
    const requestedLocalTextInputRequireVoiceprint = String(req.body?.localTextInputRequireVoiceprint ?? '').trim().toLowerCase();
    // 兼容已经发送 active 模式但遗漏客户端布尔标记的旧 Node 包；仅对明确的 subdisplay 请求启用回退判断。
    const textInputClient = textInputClientFlag
        || (displayKind === 'subdisplay' && requestedTextInputMode === 'active');
    const localTextInputRequireVoiceprint = textInputClient
        && requestedTextInputMode === 'active'
        && (requestedLocalTextInputRequireVoiceprint === 'true' || requestedLocalTextInputRequireVoiceprint === 'false')
        ? requestedLocalTextInputRequireVoiceprint === 'true'
        : null;
    return {
        displayId,
        displayKind,
        manualVoiceInput: req.body?.manualVoiceInput === 'true',
        speechStartAt: Number.isFinite(speechStartAt) ? speechStartAt : null,
        speechEndAt: Number.isFinite(speechEndAt) ? speechEndAt : null,
        textInputClient,
        localTextInputMode: textInputClient && requestedTextInputMode === 'active' ? 'active' : 'inactive',
        localTextInputRequireVoiceprint
    };
}

function normalizeTextInputCommand(text) {
    return String(text || '')
        .trim()
        .replace(/[。！？!?，,、；;：:]+$/u, '');
}

function getLocalTextInputAction(requestContext, texts) {
    if (requestContext?.textInputClient !== true) return null;
    const normalizedTexts = Array.isArray(texts)
        ? texts.map(text => String(text || '').trim()).filter(Boolean)
        : [];
    if (requestContext.localTextInputMode === 'active') return normalizedTexts.length > 0 ? 'text' : null;
    if (normalizedTexts.length !== 1) return null;
    return normalizeTextInputCommand(normalizedTexts[0]) === '开始输入' ? 'activate' : null;
}

function createLocalTextInputResponse(result, requestContext) {
    const rawSegments = getNormalizedAsrSegments(result);
    const segmentTexts = rawSegments.map(segment => segment.text);
    const fallbackText = normalizeAsrText(result?.text);
    const action = getLocalTextInputAction(
        requestContext,
        rawSegments.length > 0 ? segmentTexts : [fallbackText]
    );
    if (!action) return null;

    log('语音', `ASR本地输入旁路: displayId=${requestContext.displayId || '-'} mode=${requestContext.localTextInputMode} action=${action}`);

    const response = {
        status: 'success',
        processedByServer: false,
        localTextInputAction: action,
        ...getAsrTimingPayload(result)
    };
    if (rawSegments.length > 0) {
        response.threshold = result?.threshold;
        response.segments = rawSegments.map(segment => serializeAsrSegment(segment, result?.threshold));
        return response;
    }
    response.text = fallbackText;
    if (result?.speaker !== undefined) response.speaker = result.speaker;
    if (result?.similarityScore !== undefined) response.similarityScore = result.similarityScore;
    if (result?.threshold !== undefined) response.threshold = result.threshold;
    return response;
}

/**
 * 统一提取 ASR/声纹模型耗时，保证 HTTP 响应和旧客户端缺省字段行为一致。
 */
function getAsrTimingPayload(result = {}, fallbackAsrElapsedMs = null) {
    return {
        asrElapsedMs: normalizeElapsedMs(result.asrElapsedMs ?? fallbackAsrElapsedMs),
        voiceprintElapsedMs: normalizeElapsedMs(result.voiceprintElapsedMs)
    };
}

/**
 * 使用 Node 单调时钟计算服务器 ASR 模型耗时，不受系统时间校准影响。
 */
function getProcessElapsedMs(startNanos) {
    return Math.max(0, Math.round(Number(process.hrtime.bigint() - startNanos) / 1e6));
}

/**
 * 将 ASR HTTP 请求绑定到当前在线的显示端。
 * @param {Object} req - Express 请求
 * @param {Object} requestContext - 已解析的 ASR 请求上下文
 * @returns {string} 可处理语音指令的显示端 ID，无法绑定时返回空字符串
 */
function resolveAsrSourceDisplayId(req, requestContext) {
    const requestedDisplayId = String(requestContext?.displayId || '').trim();
    const displayKind = String(requestContext?.displayKind || '').trim().toLowerCase();
    const directDisplay = requestedDisplayId ? displayClients.get(requestedDisplayId) : null;

    // 旧网页端没有来源类型请求头，只要 ID 仍在线就保持兼容；Node 子显示端则必须命中子显示端连接。
    if (directDisplay && (displayKind !== 'subdisplay' || directDisplay.isSubDisplay === true)) {
        return requestedDisplayId;
    }

    // ID 失效时禁止猜测来源，只有明确标记的子显示端才允许按 IP 做唯一候选回退。
    if (displayKind !== 'subdisplay') {
        return '';
    }

    const clientIP = getClientIP(req);
    const candidates = [...displayClients.entries()]
        .filter(([, displayData]) => displayData.isSubDisplay === true && displayData.ip === clientIP);
    if (candidates.length !== 1) {
        log('语音', `ASR来源未唯一绑定: requested=${requestedDisplayId || '-'} kind=${displayKind} ip=${clientIP} candidates=${candidates.length}`);
        return '';
    }

    const [resolvedDisplayId] = candidates[0];
    log('语音', `ASR来源按子显示端身份绑定: requested=${requestedDisplayId || '-'} resolved=${resolvedDisplayId} ip=${clientIP}`);
    return resolvedDisplayId;
}

function getAsrSegmentTiming(requestContext, segment) {
    const requestStartAt = Number(requestContext?.speechStartAt);
    const requestEndAt = Number(requestContext?.speechEndAt);
    const segmentStart = Number(segment?.start);
    const segmentEnd = Number(segment?.end);
    if (Number.isFinite(requestStartAt) && Number.isFinite(segmentStart) && Number.isFinite(segmentEnd)
        && segmentEnd >= segmentStart) {
        return {
            speechStartAt: requestStartAt + segmentStart * 1000,
            speechEndAt: requestStartAt + segmentEnd * 1000
        };
    }
    if (Number.isFinite(requestStartAt) && Number.isFinite(requestEndAt)) {
        return { speechStartAt: requestStartAt, speechEndAt: requestEndAt };
    }
    return {};
}

function getNormalizedAsrSegments(result) {
    const rawSegments = Array.isArray(result?.segments) ? result.segments : [];
    return rawSegments
        .map(segment => ({
            ...segment,
            text: normalizeAsrText(segment?.text)
        }))
        .filter(segment => segment.text);
}

function normalizeAsrSegments(result) {
    return mergeVoiceprintSegments(getNormalizedAsrSegments(result))
        .filter(segment => hasValidContent(segment.text));
}

function getIgnoredAsrSegmentText(result) {
    return mergeVoiceprintSegments(getNormalizedAsrSegments(result))
        .filter(segment => !hasValidContent(segment.text))
        .map(segment => segment.text)
        .join('，');
}

function serializeAsrSegment(segment, defaultThreshold) {
    const serialized = {
        text: segment.text,
        speaker: segment.speaker,
        similarityScore: segment.similarityScore,
        similarityScores: segment.similarityScores,
        threshold: segment.threshold ?? defaultThreshold
    };
    for (const key of ['start', 'end', 'clusterId', 'clusterIds']) {
        if (segment[key] !== undefined) serialized[key] = segment[key];
    }
    return serialized;
}

function processRecognizedAsrResultForDisplay(displayId, result, requestContext) {
    if (globalRecordingPaused || requestContext?.manualVoiceInput || !displayId || !displayClients.has(displayId)) return [];
    // 关闭持续模式后，在途普通识别不得再次进入命令；手动识别由页面发送当前聊天。
    if (displayClients.get(displayId).state.voiceContinuousEnabled === false) return [];

    const groupedSegments = normalizeAsrSegments(result);
    if (groupedSegments.length > 0) {
        for (const segment of groupedSegments) {
            const timing = getAsrSegmentTiming(requestContext, segment);
            processDisplayVoiceInput(displayId, {
                text: segment.text,
                fullText: segment.text,
                isFinal: true,
                speaker: segment.speaker,
                similarityScore: segment.similarityScore,
                similarityScores: segment.similarityScores,
                threshold: segment.threshold ?? result.threshold,
                ...timing
            });
        }
        return groupedSegments;
    }

    const text = normalizeAsrText(result?.text);
    if (!text || !hasValidContent(text)) return [];
    processDisplayVoiceInput(displayId, {
        text,
        fullText: text,
        isFinal: true,
        speaker: result?.speaker,
        similarityScore: result?.similarityScore,
        similarityScores: result?.similarityScores,
        threshold: result?.threshold,
        ...getAsrSegmentTiming(requestContext, null)
    });
    return [];
}

app.post('/api/asr/recognize', parseAsrUpload, async (req, res) => {
    const waitingAbort = new AbortController();
    const onResponseClosed = () => { if (!res.writableEnded) waitingAbort.abort(); };
    res.once('close', onResponseClosed);
    try {
        if (!req.file) return res.status(400).json({ status: 'error', message: '未收到音频文件' });
        if (globalRecordingPaused) return res.json({ status: 'ignored', reason: 'global-recording-paused', text: '' });
        const requestContext = getAsrRequestContext(req);
        const sourceDisplayId = resolveAsrSourceDisplayId(req, requestContext);
        const processedByServer = Boolean(sourceDisplayId) && !requestContext.manualVoiceInput;
        if (!sourceDisplayId) log('语音', `ASR请求来源未绑定，仅保留回显: requested=${requestContext.displayId || '-'} kind=${requestContext.displayKind || '-'} ip=${getClientIP(req)}`);
        const result = await asrExecutorRouter.recognize(req.file.buffer, requestContext, waitingAbort.signal);
        if (res.destroyed) return;
        if (globalRecordingPaused || result?.ignored) return res.json({ status: 'ignored', reason: 'global-recording-paused', text: '' });
        const localTextInputResponse = createLocalTextInputResponse(result, requestContext);
        if (localTextInputResponse) return res.json({ ...localTextInputResponse, executorId: result.executorId });
        const metadata = { processedByServer, executorId: result.executorId, ...getAsrTimingPayload(result) };
        if (result.segments?.length) {
            const segments = normalizeAsrSegments(result);
            const ignoredText = getIgnoredAsrSegmentText(result);
            if (!segments.length) return res.json({ status: 'ignored', reason: '未检测到有效内容', text: ignoredText, segments: [], ...metadata });
            processRecognizedAsrResultForDisplay(sourceDisplayId, result, requestContext);
            return res.json({ status: 'success', threshold: result.threshold,
                segments: segments.map(segment => serializeAsrSegment(segment, result.threshold)),
                ...(ignoredText ? { ignoredText } : {}), ...metadata });
        }
        const text = normalizeAsrText(result.text);
        if (!text || !hasValidContent(text)) return res.json({ status: 'ignored', reason: '未检测到有效内容', text, ...metadata });
        processRecognizedAsrResultForDisplay(sourceDisplayId, { ...result, text }, requestContext);
        return res.json({ status: 'success', text,
            ...(result.speaker !== undefined ? { speaker: result.speaker, similarityScore: result.similarityScore,
                similarityScores: result.similarityScores, threshold: result.threshold } : {}), ...metadata });
    } catch (error) {
        if (res.destroyed || error.code === 'asr_queue_cancelled') return;
        logError('语音', `ASR识别失败: ${error.message}`);
        const statusCode = error.statusCode || (error.code === 'asr_queue_full' ? 503 : 0)
            || (error.message.includes('ASR 忙') ? 429 : 500);
        res.status(statusCode).json({ status: 'error', message: '语音识别失败: ' + error.message });
    } finally { res.off('close', onResponseClosed); }
});

app.get('/api/config', (req, res) => {
    // 夸克 Cookie 仅供服务端使用，公开配置接口不返回凭证。
    const current = config.getConfig();
    const media = { ...config.get('media', {}) };
    delete media.quarkCookie;
    delete media.bilibiliCookie;
    res.json({ status: 'success', config: { ...current, media } });
});

app.get('/api/chat/config', (req, res) => {
    res.json({ 
        status: 'success', 
        config: chat.getConfig()
    });
});

app.post('/api/chat/config', (req, res) => {
    try {
        // 外部聊天设置只允许更新全局字段，防止把完整响应中的 profile 列表再次写回。
        const globalConfig = chat.pickGlobalChatConfig(req.body);
        const newConfig = chat.setConfig(globalConfig);
        const storedChatConfig = config.get('chat', {});
        const persistedChatConfig = {
            ...(storedChatConfig && typeof storedChatConfig === 'object' ? storedChatConfig : {}),
            ...chat.pickGlobalChatConfig(newConfig)
        };
        config.set('chat', persistedChatConfig);
        const authoritativeConfig = chat.getConfig();
        broadcastToControls({ type: 'chatConfigChanged', config: authoritativeConfig });
        res.json({
            status: 'success',
            message: '聊天配置已更新',
            config: authoritativeConfig
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '配置更新失败' });
    }
});

app.post('/api/ai-roles/stop-all', async (req, res) => {
    try {
        const stopped = await aiRoles.stopAll();
        broadcastToControls({ type: 'roleList', roles: aiRoles.list() });
        res.json({ status: 'success', message: `已关闭 ${stopped} 个 Agent`, stopped });
    } catch (err) {
        res.status(500).json({ status: 'error', message: `关闭 Agent 失败: ${err.message}` });
    }
});

app.get('/api/chat/profiles', (req, res) => {
    res.json({
        status: 'success',
        ...piProfileConfig.snapshot()
    });
});

// 历史HTTP调用仍复用同一预检/事务；控制端配置保存已经迁移到AASC/WebSocket。
app.post('/api/chat/profiles', async (req, res) => {
    const result = await piProfileConfig.update({ ...req.body, type: 'chatProfilesSave' });
    res.status(result.status === 'error' ? 400 : 200).json(result);
});

app.post('/api/chat/profiles/switch', async (req, res) => {
    const result = await piProfileConfig.update({ ...req.body, type: 'chatProfileSwitch' });
    res.status(result.status === 'error' ? 400 : 200).json(result);
});

app.get('/api/chat/history', (req, res) => {
    res.json({ 
        status: 'success', 
        history: chat.getHistory()
    });
});

app.post('/api/chat/clear', (req, res) => {
    try {
        const history = req.body?.mode === 'temporary'
            ? clearTemporaryConversation(req.body) : chatHistoryClear.clear(req.body || {});
        log('Chat', `清空聊天历史 source=http mode=${req.body?.mode || '-'} target=${req.body?.target || '-'} sessionId=${req.body?.sessionId || '-'}`);
        res.json({
            status: 'success',
            message: '聊天记录已清空',
            history: history
        });
    } catch (error) {
        logError('Chat', `拒绝清空聊天历史: ${error.message}`);
        res.status(400).json({ status: 'error', message: error.message });
    }
});

app.get('/api/chat/history/export', (req, res) => {
    try {
        const payload = chat.exportHistory();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="chat-history.json"');
        res.send(JSON.stringify(payload, null, 2));
    } catch (error) {
        logError('Chat', `导出聊天历史失败: ${error.message}`);
        res.status(500).json({ status: 'error', message: `导出聊天历史失败: ${error.message}` });
    }
});

app.post('/api/chat/history/import', (req, res) => {
    try {
        const body = req.body || {};
        const payload = body.history || body;
        const result = chat.importHistory(payload, {
            mode: body.mode || 'merge',
            confirmed: body.confirmed === true
        });
        log('Chat', `导入聊天历史 source=http mode=${body.mode || 'merge'} imported=${result.importedCount} skipped=${result.skippedCount}`);
        res.json({ status: 'success', ...result });
    } catch (error) {
        logError('Chat', `导入聊天历史失败: ${error.message}`);
        res.status(400).json({ status: 'error', message: error.message });
    }
});

const { mountFullConfigBackupRoutes } = require('../modules/config/full-config-backup-http');
const fullConfigBackupService = createFullConfigBackupService({ prepareExport: () => chat.flushPendingHistoryForBackup() });
mountFullConfigBackupRoutes(app, {
    service: fullConfigBackupService,
    canRestart: () => typeof process.send === 'function' && process.connected === true,
    requestRestart: requestManagedServerRestart,
    logger: (level, message) => level === 'error' ? logError('Config', message) : log('Config', message)
});

app.get('/api/aasc-user/export', (req, res) => {
    try {
        const payload = chat.exportUserConfig();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="aasc-user-config.json"');
        res.send(JSON.stringify(payload, null, 2));
    } catch (error) {
        logError('Config', `导出 aasc-user 配置失败: ${error.message}`);
        res.status(500).json({ status: 'error', message: `导出配置失败: ${error.message}` });
    }
});

app.post('/api/aasc-user/import', (req, res) => {
    try {
        const body = req.body || {};
        const payload = body.config || body;
        const result = chat.importUserConfig(payload, {
            mode: body.mode || 'merge',
            confirmed: body.confirmed === true
        });
        log('Config', `导入 aasc-user 配置 source=http mode=${body.mode || 'merge'} written=${result.writtenCount} deleted=${result.deletedCount}`);
        res.json({ status: 'success', message: '配置导入完成，请重启服务端使全部配置生效', ...result });
    } catch (error) {
        logError('Config', `导入 aasc-user 配置失败: ${error.message}`);
        res.status(400).json({ status: 'error', message: error.message });
    }
});

app.post('/api/chat/round', (req, res) => {
    try {
        const result = chat.deleteConversationRound(req.body || {});
        res.json({
            status: result.success ? 'success' : 'error',
            message: result.message || (result.success ? '本轮对话已删除' : '删除本轮对话失败'),
            history: result.history
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: `删除本轮对话失败: ${error.message}` });
    }
});

app.get('/api/chat/sessions', (req, res) => {
    const target = String(req.query.target || '').trim();
    if (target) {
        return res.json({ status: 'success', sessions: chat.listSessions(target) });
    }
    res.json({ status: 'success', sessions: chat.listAllSessions() });
});

app.post('/api/chat/sessions/create', (req, res) => {
    const { target, name } = req.body;
    if (!target) {
        return res.json({ status: 'error', message: '缺少 target 参数' });
    }
    const session = chat.createSession(target, name || '新会话');
    res.json({ status: 'success', session });
});

app.post('/api/chat/sessions/delete', (req, res) => {
    const { target, sessionId } = req.body;
    const success = chat.deleteSession(target, sessionId);
    if (success) {
        res.json({ status: 'success' });
    } else {
        res.json({ status: 'error', message: '删除失败（默认会话不可删除或目标不存在）' });
    }
});

app.post('/api/chat/sessions/switch', (req, res) => {
    const { target, sessionId } = req.body;
    const success = chat.switchSession(target, sessionId);
    if (success) {
        res.json({ status: 'success', sessionId });
    } else {
        res.json({ status: 'error', message: '切换失败（会话不存在）' });
    }
});

app.get('/api/chat/templates', (req, res) => {
    res.json({ 
        status: 'success', 
        templates: chat.getTemplates()
    });
});

app.post('/api/chat/templates', (req, res) => {
    try {
        const templates = chat.setTemplates(req.body.templates);
        res.json({ 
            status: 'success', 
            templates: templates
        });
    } catch (err) {
        res.status(400).json({ status: 'error', message: `模板更新失败: ${err.message}` });
    }
});

app.post('/api/chat/templates/add', (req, res) => {
    try {
        const templates = chat.addTemplate(req.body);
        res.json({ 
            status: 'success', 
            templates: templates
        });
    } catch (err) {
        res.status(400).json({ status: 'error', message: `模板添加失败: ${err.message}` });
    }
});

app.delete('/api/chat/templates/:id', (req, res) => {
    try {
        const templates = chat.removeTemplate(req.params.id);
        res.json({ 
            status: 'success', 
            templates: templates
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '模板删除失败' });
    }
});

app.get('/api/reminders', (req, res) => {
    res.json({ 
        status: 'success', 
        reminders: reminder.getAllReminders()
    });
});

app.post('/api/reminders', (req, res) => {
    try {
        const { content, time, type, methods, repeat } = req.body;
        
        if (!content || !time) {
            return res.status(400).json({ status: 'error', message: '内容和时间不能为空' });
        }
        
        const newReminder = reminder.addReminder({ content, time, type, methods, repeat });
        res.json({ 
            status: 'success', 
            message: '提醒已创建',
            reminder: newReminder
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '创建提醒失败: ' + err.message });
    }
});

app.put('/api/reminders/:id', (req, res) => {
    try {
        const updated = reminder.updateReminder(req.params.id, req.body);
        if (!updated) {
            return res.status(404).json({ status: 'error', message: '提醒不存在' });
        }
        res.json({ 
            status: 'success', 
            message: '提醒已更新',
            reminder: updated
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '更新提醒失败: ' + err.message });
    }
});

app.delete('/api/reminders/:id', (req, res) => {
    try {
        const deleted = reminder.deleteReminder(req.params.id);
        if (!deleted) {
            return res.status(404).json({ status: 'error', message: '提醒不存在' });
        }
        res.json({ 
            status: 'success', 
            message: '提醒已删除'
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '删除提醒失败: ' + err.message });
    }
});

app.post('/api/reminders/:id/toggle', (req, res) => {
    try {
        const { enabled } = req.body;
        const updated = reminder.toggleReminder(req.params.id, enabled);
        if (!updated) {
            return res.status(404).json({ status: 'error', message: '提醒不存在' });
        }
        res.json({ 
            status: 'success', 
            message: enabled ? '提醒已启用' : '提醒已禁用',
            reminder: updated
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '操作失败: ' + err.message });
    }
});

app.post('/api/reminders/test', async (req, res) => {
    try {
        await reminder.testReminder(req.body);
        res.json({ 
            status: 'success', 
            message: '测试提醒已发送'
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '测试提醒失败: ' + err.message });
    }
});

app.post('/api/reminders/:id/test', async (req, res) => {
    try {
        const reminderData = reminder.getReminder(req.params.id);
        if (!reminderData) {
            return res.status(404).json({ status: 'error', message: '提醒不存在' });
        }
        
        const { displayId } = req.body;
        
        if (displayId) {
            const displayData = displayClients.get(displayId);
            if (!displayData) {
                return res.status(404).json({ status: 'error', message: '显示端不存在' });
            }
            await reminder.testReminder(reminderData, displayId, sendToDisplay);
        } else {
            await reminder.testReminder(reminderData);
        }
        
        res.json({ 
            status: 'success', 
            message: '测试提醒已发送'
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '测试提醒失败: ' + err.message });
    }
});

const { createBilibiliStreamService } = require('../modules/media/bilibili-stream-service');
const bilibiliHttp = createSourceHttpClient(require('axios'), () => getSourceProxyUrl('bilibili'));
const bilibiliStreamService = createBilibiliStreamService({ client: bilibiliHttp, getCookie: () => config.get('media.bilibiliCookie', '') || process.env.BILIBILI_COOKIE || '' });
const { createBilibiliSearchService } = require('../modules/media/bilibili-search-service');
const { createBilibiliDiscoveryService } = require('../modules/media/bilibili-discovery-service');
const { createBilibiliDanmakuService } = require('../modules/media/bilibili-danmaku-service');
const { BilibiliDownloads } = require('../modules/media/bilibili-download-service');
const { parseVideoUrl: parseBilibiliVideoUrl, defaultCollection, defaultMetadata } = require('../modules/media/bilibili-list-service');
const fetchBilibiliCollection = id => defaultCollection(id, bilibiliHttp);
// B 站搜索按源代理开关解析代理地址，代理仅作用于服务端外部请求。
const searchBilibili = createBilibiliSearchService({ getProxyUrl: () => getSourceProxyUrl('bilibili', false) });
// B 站首页与相关推荐同搜索共用源代理开关。
const discoveryBilibili = createBilibiliDiscoveryService({ getProxyUrl: () => getSourceProxyUrl('bilibili', false) });
// B 站弹幕接口同样按源代理开关解析代理地址。
const danmakuBilibili = createBilibiliDanmakuService({ getProxyUrl: () => getSourceProxyUrl('bilibili', false) });
const bilibiliDownloads = new BilibiliDownloads({
    indexPath: path.join(USER_CONFIG_DIR, 'bilibili-downloads.json'),
    getTarget: (id, writable) => quarkDirectoryDownloads.getTarget(id, writable),
    streamService: bilibiliStreamService, fetchCollection: fetchBilibiliCollection,
    notify: job => broadcastToControls({ type: 'bilibiliDownload', ...job })
});
// 不同服务器上的显示端也可通过 MSE 读取公共媒体分段和 Range 响应头。
app.use('/api/bilibili', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
});
app.get('/api/bilibili/search', async (req, res) => {
    try {
        const result = await searchBilibili(req.query.keyword, req.query.page || 1);
        // 为每个结果附加本地已下载状态，供前端显示“已下载”。
        const videos = await Promise.all(result.videos.map(async video => ({
            ...video,
            downloaded: Boolean(await bilibiliDownloads.lookup(video))
        })));
        res.json({ status: 'success', ...result, videos });
    } catch (error) { res.status(502).json({ status: 'error', message: error.message }); }
});
app.get('/api/bilibili/home', async (req, res) => {
    try { res.json({ status: 'success', ...await discoveryBilibili.home(req.query.page || 1) }); }
    catch (error) { res.status(502).json({ status: 'error', message: error.message }); }
});
app.get('/api/bilibili/related', async (req, res) => {
    try { res.json({ status: 'success', ...await discoveryBilibili.related(req.query.bvid) }); }
    catch (error) { res.status(502).json({ status: 'error', message: error.message }); }
});
app.get('/api/bilibili/downloaded', async (req, res) => {
    try {
        // 复用视频 URL 解析校验 bvid/page；非法 bvid 会在此抛错并返回 400。
        const video = parseBilibiliVideoUrl(`https://www.bilibili.com/video/${req.query.bvid}?p=${req.query.page || 1}`);
        res.json({ status: 'success', downloaded: Boolean(await bilibiliDownloads.lookup(video)) });
    } catch (error) { res.status(400).json({ status: 'error', message: error.message }); }
});
app.get('/api/bilibili/danmaku/:bvid/:page', async (req, res) => {
    try {
        const result = await danmakuBilibili.get(req.params.bvid, req.params.page);
        res.set('Cache-Control', 'private, max-age=600');
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(502).json({ status: 'error', message: error.message });
    }
});
app.post('/api/bilibili/download', (req, res) => {
    try {
        const { url, targetId, title, category = '' } = req.body || {};
        if (typeof url !== 'string' || typeof targetId !== 'string') throw new Error('请选择视频和目标媒体库');
        res.json({ status: 'success', job: bilibiliDownloads.start(url, targetId, title, category) });
    } catch (error) { res.status(400).json({ status: 'error', message: error.message }); }
});
app.get('/api/bilibili/download', (req, res) => res.json({ status: 'success', job: bilibiliDownloads.job }));
app.get('/api/bilibili/local/:bvid', async (req, res) => {
    try {
        const video = parseBilibiliVideoUrl(`https://www.bilibili.com/video/${req.params.bvid}?p=${encodeURIComponent(String(req.query.p || '1'))}`);
        if (!await serveQuarkDirectoryDownload(req, res, bilibiliDownloads.source, bilibiliDownloads.key(video), bilibiliDownloads.index)) res.status(404).json({ status: 'error', message: '本地视频不存在' });
    } catch (error) { if (!res.headersSent) res.status(400).json({ status: 'error', message: error.message }); else res.destroy(); }
});
app.get('/api/bilibili/resolve', async (req, res) => {
    try {
        const parsed = parseBilibiliVideoUrl(req.query.url);
        if (await bilibiliDownloads.lookup(parsed)) return res.json({ status: 'success', url: `/api/bilibili/local/${parsed.bvid}?p=${parsed.page}`, dash: false, local: true });
        let video;
        let dash = false;
        try { video = await bilibiliStreamService.resolveDash(req.query.url); dash = true; }
        catch { video = await bilibiliStreamService.resolve(req.query.url); }
        const prefix = `${encodeURIComponent(video.bvid)}?p=${video.page}`;
        res.json({ status: 'success', url: dash ? `/api/bilibili/dash/${prefix}` : `/api/bilibili/video/${prefix}`,
            dash, fallbackUrl: dash ? `/api/bilibili/video/${prefix}` : undefined,
            quality: dash ? video.video.quality : video.quality, width: dash ? video.video.width : video.width, height: dash ? video.video.height : video.height });
    } catch (error) { res.status(502).json({ status: 'error', message: error.message }); }
});
app.get('/api/bilibili/dash/:bvid', async (req, res) => {
    try {
        const url = `https://www.bilibili.com/video/${req.params.bvid}?p=${encodeURIComponent(String(req.query.p || '1'))}`;
        res.type('application/dash+xml').send(await bilibiliStreamService.manifest(url));
    } catch (error) { res.status(502).json({ status: 'error', message: error.message }); }
});
app.all('/api/bilibili/dash/:bvid/:track', async (req, res) => {
    if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).end();
    try {
        const url = `https://www.bilibili.com/video/${req.params.bvid}?p=${encodeURIComponent(String(req.query.p || '1'))}`;
        await bilibiliStreamService.stream(url, req, res, req.params.track);
    } catch (error) {
        if (!res.headersSent) res.status(502).json({ status: 'error', message: error.message });
        else res.destroy();
    }
});
app.all('/api/bilibili/video/:bvid', async (req, res) => {
    if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).end();
    try {
        const url = `https://www.bilibili.com/video/${req.params.bvid}?p=${encodeURIComponent(String(req.query.p || '1'))}`;
        await bilibiliStreamService.stream(url, req, res);
    } catch (error) {
        if (!res.headersSent) res.status(502).json({ status: 'error', message: error.message });
        else res.destroy();
    }
});

// 目录与单文件下载共用来源校验：主服务器直接查本地库，子服务器查网络索引。
async function assertQuarkDownloadSource(nodeId, libraryId) {
    if (typeof nodeId !== 'string' || typeof libraryId !== 'string') throw new Error('来源或目标无效');
    if (nodeId === AASC_MAIN_NODE_ID) {
        const source = mediaLibraryManager.getLibrary(libraryId);
        if (!source || source.config.type !== 'quark') throw new Error('夸克媒体库不存在');
        return;
    }
    const index = await aascMediaIndexService.buildNetworkIndex('/');
    const source = index.sources?.find(s => s.node?.nodeId === nodeId)?.libraries?.find(lib => lib.id === libraryId);
    if (!source || source.type !== 'quark') throw new Error('夸克子服务器媒体库不存在或不可用');
}

app.post('/api/quark-directory-downloads', async (req, res) => {
    try {
        const { nodeId = AASC_MAIN_NODE_ID, libraryId, targetId, path: dirPath = '/', category = '' } = req.body || {};
        await assertQuarkDownloadSource(nodeId, libraryId);
        if (typeof targetId !== 'string') throw new Error('来源或目标无效');
        const job = quarkDirectoryDownloads.start({ nodeId, libraryId }, dirPath, targetId, category);
        res.json({ status: 'success', job });
    } catch (error) { res.status(400).json({ status: 'error', message: error.message }); }
});
app.post('/api/quark-file-downloads', async (req, res) => {
    try {
        const { nodeId = AASC_MAIN_NODE_ID, libraryId, targetId, path: filePath, size, modifiedTime, category = '' } = req.body || {};
        if (typeof targetId !== 'string' || typeof filePath !== 'string') throw new Error('下载参数无效');
        await assertQuarkDownloadSource(nodeId, libraryId);
        const job = quarkDirectoryDownloads.startFile({ nodeId, libraryId }, filePath, targetId, { size, modifiedTime, category });
        res.json({ status: 'success', job });
    } catch (error) { res.status(400).json({ status: 'error', message: error.message }); }
});
app.get('/api/quark-directory-downloads', (req, res) => res.json({ status: 'success', job: quarkDirectoryDownloads.job }));

const { TaskMediaDownloadIndex } = require('../modules/media/task-media-download-index');
const { registerTaskMediaRoutes } = require('../modules/media/task-media-routes');
const taskMediaDownloads = new TaskMediaDownloadIndex({
    indexPath: path.join(USER_CONFIG_DIR, 'task-media-downloads.json'),
    getTarget: (id, writable) => quarkDirectoryDownloads.getTarget(id, writable)
});
registerTaskMediaRoutes(app, {
    manager: mediaLibraryManager,
    index: taskMediaDownloads,
    getTarget: (id, writable) => quarkDirectoryDownloads.getTarget(id, writable),
    getBaseUrl: () => `${useHttps ? 'https' : 'http'}://${getLocalIP()}:${PORT}`
});

app.get('/api/media-library-providers', (req, res) => res.json({ status: 'success', providers: mediaLibraryManager.listTaskMediaSources() }));
require('../modules/media/media-library-search-routes').registerMediaSearchRoutes(app, { manager: mediaLibraryManager, registry: aascServerRegistry });

app.get('/api/media-libraries', async (req, res) => {
    try {
        const libraries = await Promise.all(mediaLibraryManager.listLibraries().map(async library => library.type === 'quark'
            ? { ...library, downloaded: Boolean(await quarkDirectoryDownloads.lookupDirectory({ nodeId: AASC_MAIN_NODE_ID, libraryId: library.id }, '/')) }
            : library));
        res.json({
            status: 'success',
            libraries,
            defaultLibraryId: mediaLibraryManager.getDefaultLibraryId()
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
});

app.post('/api/media-libraries', async (req, res) => {
    try {
        const { name, type, path: libPath, rootPath, url, providerId, server, share, domain, username, password, passcode, readonly } = req.body;
        
        if (!name) {
            return res.status(400).json({ status: 'error', message: '名称不能为空' });
        }
        
        const config = await mediaLibraryManager.addLibraryFromConfig({
            name,
            type: type || 'local',
            path: libPath,
            rootPath,
            url,
            providerId,
            server,
            share,
            domain,
            username,
            password,
            passcode,
            readonly: readonly || false
        });
        
        if (type === 'local' || !type) {
            const library = mediaLibraryManager.getLibrary(config.id);
            if (library && library.provider && library.provider.getRoutePrefix && library.provider.getBasePath) {
                const routePrefix = library.provider.getRoutePrefix();
                const basePath = library.provider.getBasePath();
                const isUploadsDir = library.provider.isUploadsDir;
                
                if (!isUploadsDir) {
                    app.use(routePrefix, staticWithMhtmlMime(basePath));
                    log('媒体库', `动态添加静态路由: ${routePrefix} -> ${basePath}`);
                }
            }
        }
        
        res.json({ status: 'success', library: config.type === 'quark' ? { ...config, passcode: undefined } : config.type === 'webdav' ? { ...config, password: undefined } : config });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.put('/api/media-libraries/:id', (req, res) => {
    try {
        const { id } = req.params;
        const { name, readonly, isDefault, rootPath } = req.body;
        
        const updates = {};
        if (name !== undefined) updates.name = name;
        if (readonly !== undefined) updates.readonly = readonly;
        if (rootPath !== undefined) updates.rootPath = rootPath;
        
        const config = mediaLibraryManager.updateLibraryConfig(id, updates);
        
        if (isDefault) {
            mediaLibraryManager.setDefault(id);
        }
        
        res.json({ status: 'success', library: config.type === 'quark' ? { ...config, passcode: undefined } : config });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.delete('/api/media-libraries/:id', async (req, res) => {
    try {
        await mediaLibraryManager.removeLibrary(req.params.id);
        mediaLibraryManager.saveConfig();
        res.json({ status: 'success', message: '媒体库已删除' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/media-libraries/:id/list', async (req, res) => {
    try {
        const { path: dirPath = '/' } = req.query;
        const items = await mediaLibraryManager.list(req.params.id, dirPath);
        const library = mediaLibraryManager.getLibrary(req.params.id);
        if (library?.config.type === 'quark') await attachQuarkItemDownloaded({ nodeId: AASC_MAIN_NODE_ID, libraryId: req.params.id }, items);
        res.json({ status: 'success', items });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/media-libraries/:id/upload', uploadMiddleware.single('file'), async (req, res) => {
    try {
        const file = req.file;
        const dirPath = req.body.path || '/';
        
        if (!file) {
            return res.status(400).json({ status: 'error', message: '没有上传文件' });
        }
        
        const fileObj = {
            filename: file.originalname,
            data: fs.readFileSync(file.path),
            contentType: file.mimetype
        };
        fs.unlinkSync(file.path);
        
        const result = await mediaLibraryManager.upload(req.params.id, dirPath, fileObj);
        fileObj.data = null;
        res.json({ status: 'success', file: result });
    } catch (err) {
        if (req.file && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.delete('/api/media-libraries/:id/file', async (req, res) => {
    try {
        const { path: filePath } = req.query;
        
        if (!filePath) {
            return res.status(400).json({ status: 'error', message: '路径不能为空' });
        }
        
        await mediaLibraryManager.delete(req.params.id, filePath);
        res.json({ status: 'success', message: '文件已删除' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/media-libraries/:id/folder', async (req, res) => {
    try {
        const { path: dirPath, name } = req.body;
        
        if (!name) {
            return res.status(400).json({ status: 'error', message: '文件夹名称不能为空' });
        }
        
        const result = await mediaLibraryManager.createFolder(req.params.id, dirPath || '/', name);
        res.json({ status: 'success', folder: result });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.delete('/api/media-libraries/:id/folder', async (req, res) => {
    try {
        const { path: folderPath } = req.query;
        
        if (!folderPath) {
            return res.status(400).json({ status: 'error', message: '路径不能为空' });
        }
        
        await mediaLibraryManager.deleteFolder(req.params.id, folderPath);
        res.json({ status: 'success', message: '文件夹已删除' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/media-libraries/:id/set-default', (req, res) => {
    try {
        mediaLibraryManager.setDefault(req.params.id);
        res.json({ status: 'success', message: '已设为默认媒体库' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/media-libraries/:id/proxy/*', async (req, res) => {
    try {
        // Express 通配参数不含起始斜杠；统一恢复目录清单使用的根路径格式，
        // 保证任务提供器按清单路径查找媒体时与本地/HTTP/SMB 提供器一致。
        const filePath = req.params[0] ? '/' + req.params[0].replace(/^\/+/, '') : '';

        if (!filePath) {
            return res.status(400).json({ status: 'error', message: '文件路径不能为空' });
        }
        if (await serveQuarkDirectoryDownload(req, res, { nodeId: AASC_MAIN_NODE_ID, libraryId: req.params.id }, '/' + filePath.replace(/^\/+/, ''), quarkDirectoryDownloads)) return;
        const webdavDownload = req.query.download === '1' && mediaLibraryManager.getLibrary(req.params.id)?.config.type === 'webdav';
        if (webdavDownload) res.attachment(path.basename(filePath));
        if (req.query.download === '1' && !webdavDownload) {
            const library = mediaLibraryManager.getLibrary(req.params.id);
            if (!library || library.config.type !== 'quark' || typeof library.provider.getDownloadStream !== 'function') return res.status(400).json({ status: 'error', message: '不支持下载该媒体' });
            const result = await library.provider.getDownloadStream(filePath, req.headers.range);
            if (res.destroyed) { result.stream.destroy(); return; }
            res.status(result.statusCode);
            res.attachment(result.fileName);
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Cache-Control', 'private, no-store');
            for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
            result.stream.on('error', () => res.destroy());
            res.on('close', () => result.stream.destroy());
            result.stream.pipe(res);
            return;
        }
        if (req.query.prepare === '1') {
            const library = mediaLibraryManager.getLibrary(req.params.id);
            if (!library || library.config.type !== 'quark' || typeof library.provider.prepareVideo !== 'function') return res.status(400).json({ status: 'error', message: '不支持缓存该媒体' });
            // 新客户端按行接收进度；旧客户端仍收到完整 JSON。远程代理原样转发。
            const live = req.query.progress === '1';
            res.setHeader('Content-Type', live ? 'application/x-ndjson; charset=utf-8' : 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.write(live ? '\n' : ' ');
            const heartbeat = setInterval(() => { if (!res.destroyed) res.write(live ? '\n' : ' '); }, 15000);
            const progress = live ? event => { if (!res.destroyed) res.write(JSON.stringify({ type: 'progress', ...event }) + '\n'); } : null;
            try {
                await library.provider.prepareVideo(filePath, progress);
                if (!res.destroyed) res.end(JSON.stringify({ status: 'success' }) + (live ? '\n' : ''));
            } catch (error) {
                if (!res.destroyed) res.end(JSON.stringify({ status: 'error', message: error.message }) + (live ? '\n' : ''));
            } finally { clearInterval(heartbeat); }
            return;
        }
        if (req.query.thumbnail === '1') {
            const library = mediaLibraryManager.getLibrary(req.params.id);
            if (!library || library.config.type !== 'quark' || typeof library.provider.getThumbnailStream !== 'function') return res.status(400).json({ status: 'error', message: '不支持视频缩略图' });
            const result = await library.provider.getThumbnailStream(filePath);
            res.status(result.statusCode);
            for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
            result.stream.on('error', () => res.destroy());
            res.on('close', () => result.stream.destroy());
            result.stream.pipe(res);
            return;
        }

        const ext = filePath.toLowerCase().split('.').pop();
        const mimeTypes = {
            'jpg': 'image/jpeg',
            'jpeg': 'image/jpeg',
            'png': 'image/png',
            'gif': 'image/gif',
            'webp': 'image/webp',
            'mp4': 'video/mp4',
            'webm': 'video/webm',
            'mov': 'video/quicktime',
            'avi': 'video/x-msvideo',
            'mkv': 'video/x-matroska',
            'wav': 'audio/wav',
            'ogg': 'audio/ogg',
            'mp3': 'audio/mpeg'
        };

        const contentType = mimeTypes[ext] || 'application/octet-stream';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Accept-Ranges', 'bytes');

        // 用文件大小解析 Range（本地/SMB 有精确 size → 支持视频 seek；http 库 size 未知时回落全量）
        let range = null;
        try {
            const fileInfo = await mediaLibraryManager.getFile(req.params.id, filePath);
            if (fileInfo && fileInfo.size) {
                const library = mediaLibraryManager.getLibrary(req.params.id);
                const provider = library ? library.provider : null;
                range = provider ? provider.parseRange(req.headers.range, fileInfo.size) : null;
            }
        } catch (e) {
        }

        const result = await mediaLibraryManager.getFileStream(req.params.id, filePath, range);

        res.status(result.statusCode);
        // provider 明确给出的响应头覆盖 mimeTypes 兜底（http 库带上游 content-type 等）
        if (result.headers) {
            for (const h of Object.keys(result.headers)) {
                res.setHeader(h, result.headers[h]);
            }
        }

        result.stream.pipe(res);

        req.on('close', () => {
            if (result.stream && typeof result.stream.destroy === 'function') {
                result.stream.destroy();
            }
        });

        result.stream.on('error', (err) => {
            if (!res.headersSent) {
                res.status(500).json({ status: 'error', message: err.message });
            } else {
                res.end();
            }
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// 通用 HTTPS 媒体代理：服务器 HTTPS 时，控制端手动输入的 http:// 媒体 URL 由
// sendToDisplay 重写为同源 /api/media-proxy，绕开浏览器/WebView 混合内容拦截。
// 流式转发 + Range 透传（relay 上游 206/200），支持视频 seek。
app.get('/api/media-proxy', (req, res) => {
    const target = typeof req.query.url === 'string' ? req.query.url : '';

    if (!target || !/^https?:\/\//i.test(target)) {
        return res.status(400).json({ status: 'error', message: '无效的URL' });
    }

    // SSRF 基础防护：屏蔽本机回环/链路本地/云元数据地址；内网媒体（192.168.x 等）放行，
    // 因为本系统媒体库本身即内网资源（威胁模型是已认证控制端，非匿名外网）
    try {
        const u = new URL(target);
        const host = u.hostname.toLowerCase();
        const isLocalOnly = host === 'localhost' || host === '127.0.0.1' || host === '::1' ||
            host === '0.0.0.0' || host === '169.254.169.254' ||
            /^127\./.test(host) || /^169\.254\./.test(host) || /^fe80:/.test(host) || host.endsWith('.local');
        if (isLocalOnly) {
            return res.status(403).json({ status: 'error', message: '不允许代理访问该地址' });
        }
    } catch (e) {
        return res.status(400).json({ status: 'error', message: '无效的URL' });
    }

    const client = target.startsWith('https') ? https : http;
    const upstreamOptions = { headers: {} };
    if (req.headers.range) {
        upstreamOptions.headers.Range = req.headers.range;
    }

    const upstream = client.get(target, upstreamOptions, (upRes) => {
        if (upRes.statusCode !== 200 && upRes.statusCode !== 206) {
            res.status(502).json({ status: 'error', message: '上游错误: ' + upRes.statusCode });
            upRes.resume();
            return;
        }
        res.status(upRes.statusCode);
        for (const h of ['content-type', 'content-range', 'accept-ranges', 'content-length', 'content-disposition']) {
            if (upRes.headers[h]) res.setHeader(h, upRes.headers[h]);
        }
        upRes.pipe(res);
        req.on('close', () => upRes.destroy());
    });

    upstream.setTimeout(15000, () => upstream.destroy(new Error('代理请求超时')));
    upstream.on('error', (err) => {
        if (!res.headersSent) {
            res.status(504).json({ status: 'error', message: '代理请求失败: ' + err.message });
        } else {
            res.end();
        }
    });
});

app.get('/api/status', (req, res) => {
    res.json({
        status: 'ok',
        uptime: Math.floor((Date.now() - serverStartTime) / 1000),
        displayCount: displayClients.size,
        controlCount: controlClients.size,
        serverStartTime: serverStartTime,
        versions: getRuntimeVersionInfo({
            projectRoot: PROJECT_ROOT,
            codeRoot: CODE_ROOT,
            nodeModulesRoot: NODE_MODULES_ROOT,
            serverVersion: process.env.AASC_SERVER_VERSION,
            displayVersion: getDisplayVersion()
        })
    });
});

app.get('/api/logs', (req, res) => {
    const filters = {
        search: req.query.search || '',
        levels: req.query.levels ? req.query.levels.split(',') : [],
        devices: req.query.devices ? req.query.devices.split(',') : [],
        categories: req.query.categories ? req.query.categories.split(',') : [],
        timeRange: req.query.timeRange || 'all',
        limit: req.query.limit ? parseInt(req.query.limit) : 200
    };
    const entries = logBuffer.getEntries(filters);
    res.json({
        status: 'ok',
        total: logBuffer.size,
        filtered: entries.length,
        entries: entries,
        categories: logBuffer.getCategories()
    });
});

registerLogBrainApi(app, {
    logBrain,
    llmService: chat
});

app.get('/api/system-stats', (req, res) => {
    res.json({
        status: 'ok',
        stats: systemMonitor.getStats()
    });
});

app.get('/api/map-data', (req, res) => {
    try {
        const localIP = getLocalIP();
        const actors = [];
        
        actors.push({
            address: { ip: localIP, role: 'server', name: 'main' },
            status: 'ready',
            capabilities: [
                { id: 'routing', name: '消息路由', category: 'special', level: 5 },
                { id: 'media-library', name: '媒体库管理', category: 'special', level: 3 },
                { id: 'chat', name: 'AI对话', category: 'professional', level: 4 }
            ],
            lastHeartbeat: Date.now(),
            metadata: {
                resources: {
                    hasSpeaker: true
                }
            }
        });
        
        displayClients.forEach((state, displayId) => {
            const caps = state.state?.capabilities || DEFAULT_CAPABILITIES;
            const capabilities = [];
            if (caps.mediaRendering) {
                capabilities.push({ id: 'display', name: '显示', category: 'basic', level: 2 });
            }
            if (caps.voicePlayback) {
                capabilities.push({ id: 'voice-broadcast', name: '语音播报', category: 'professional', level: 3 });
            }
            if (caps.voiceRecording) {
                capabilities.push({ id: 'voice-recording', name: '语音录音', category: 'professional', level: 2 });
            }
           if (caps.voiceRecognition) {
               capabilities.push({ id: 'voice-recognition', name: '语音识别', category: 'professional', level: 3 });
           }
            if (caps.ttsGeneration) {
                capabilities.push({ id: 'voice-generation', name: '语音生成', category: 'professional', level: 3 });
            }
            if (caps.displayText) {
                capabilities.push({ id: 'display-text', name: '文本显示', category: 'basic', level: 2 });
            }
            if (caps.ocrAvailable === true) {
                capabilities.push({ id: 'ocr', name: '图像文字识别（OCR）', category: 'professional', level: 3 });
            }
            if (caps.yolo11nAvailable === true) {
                capabilities.push({ id: 'yolo11n', name: '目标检测（YOLO11n）', category: 'professional', level: 3 });
            }
            actors.push({
                address: { ip: state.state?.browserInfo?.ip || state.ip || 'unknown', role: 'display', name: displayId },
                status: state.state?.isPlaying ? 'busy' : 'ready',
                capabilities: capabilities,
                lastHeartbeat: Date.now(),
                metadata: {
                    browserInfo: state.state?.browserInfo,
                    canvasSize: state.state?.canvasSize
                }
            });
        });
        
        controlClients.forEach((clientData, clientId) => {
            actors.push({
                address: { ip: clientData?.ip || 'unknown', role: 'control', name: clientId },
                status: 'ready',
                capabilities: [
                    { id: 'control', name: '控制', category: 'basic', level: 1 }
                ],
                lastHeartbeat: Date.now()
            });
        });
        
        res.json({
            status: 'success',
            data: {
                actors: actors,
                exportedAt: Date.now()
            }
        });
    } catch (err) {
        logError('错误', `获取地图数据失败: ${err.message}`);
        res.status(500).json({ status: 'error', message: '获取地图数据失败: ' + err.message });
    }
});

app.get('/api/actors', (req, res) => {
    try {
        const localIP = getLocalIP();
        const actors = [];
        
        actors.push({
            address: { ip: localIP, role: 'server', name: 'main' },
            status: 'ready',
            capabilities: [
                { id: 'routing', name: '消息路由', category: 'special', level: 5 },
                { id: 'media-library', name: '媒体库管理', category: 'special', level: 3 },
                { id: 'chat', name: 'AI对话', category: 'professional', level: 4 }
            ],
            lastHeartbeat: Date.now()
        });
        
        displayClients.forEach((state, displayId) => {
            const caps = state.state?.capabilities || DEFAULT_CAPABILITIES;
            const capabilities = [];
            if (caps.mediaRendering) {
                capabilities.push({ id: 'display', name: '显示', category: 'basic', level: 2 });
            }
            if (caps.voicePlayback) {
                capabilities.push({ id: 'voice-broadcast', name: '语音播报', category: 'professional', level: 3 });
            }
            if (caps.ttsGeneration) {
                capabilities.push({ id: 'voice-generation', name: '语音生成', category: 'professional', level: 3 });
            }
            if (caps.ocrAvailable === true) {
                capabilities.push({ id: 'ocr', name: '图像文字识别（OCR）', category: 'professional', level: 3 });
            }
            if (caps.yolo11nAvailable === true) {
                capabilities.push({ id: 'yolo11n', name: '目标检测（YOLO11n）', category: 'professional', level: 3 });
            }
            actors.push({
                address: { ip: state.state?.browserInfo?.ip || state.ip || 'unknown', role: 'display', name: displayId },
                status: state.state?.isPlaying ? 'busy' : 'ready',
                capabilities: capabilities,
                lastHeartbeat: Date.now()
            });
        });
        
        res.json({
            status: 'success',
            actors: actors
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '获取执行者数据失败' });
    }
});

app.post('/api/time/parse', (req, res) => {
    try {
        const { text } = req.body;
        if (!text) {
            return res.status(400).json({ status: 'error', message: '缺少文本参数' });
        }
        
        const timeParser = require('./src/core/utils/time-parser');
        const result = timeParser.parseTime(text);
        
        res.json({
            status: 'success',
            result: result
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

const mapPositionsPath = path.join(USER_CONFIG_DIR, 'map-positions.json');

function loadMapPositions() {
    try {
        if (fs.existsSync(mapPositionsPath)) {
            const data = fs.readFileSync(mapPositionsPath, 'utf8');
            return JSON.parse(data);
        }
    } catch (error) {
        logError('错误', `加载地图位置失败: ${error.message}`);
    }
    return {};
}

function saveMapPositions(positions) {
    try {
        const dir = path.dirname(mapPositionsPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(mapPositionsPath, JSON.stringify(positions, null, 2), 'utf8');
        return true;
    } catch (error) {
        logError('错误', `保存地图位置失败: ${error.message}`);
        return false;
    }
}

app.get('/api/map-positions', (req, res) => {
    const positions = loadMapPositions();
    res.json({
        status: 'success',
        positions: positions
    });
});

app.put('/api/map-positions/:id', (req, res) => {
    const { id } = req.params;
    const { position } = req.body;
    
    if (!position || typeof position.x !== 'number' || typeof position.y !== 'number') {
        return res.status(400).json({
            status: 'error',
            message: '无效的位置数据'
        });
    }
    
    const positions = loadMapPositions();
    positions[id] = { position, updatedAt: Date.now() };
    
    if (saveMapPositions(positions)) {
        res.json({
            status: 'success',
            message: '位置保存成功'
        });
    } else {
        res.status(500).json({
            status: 'error',
            message: '保存位置失败'
        });
    }
});

app.get('/api/mute', (req, res) => {
    res.json({
        status: 'success',
        isMuted: muteState.isMuted
    });
});

app.get('/api/device-events', (req, res) => {
    res.json({
        status: 'success',
        events: config.getDeviceEvents()
    });
});

app.put('/api/device-events/:ip', (req, res) => {
    try {
        const { ip } = req.params;
        const { onConnect, onDisconnect } = req.body;
        
        if (!ip) {
            return res.status(400).json({ status: 'error', message: 'IP 参数不能为空' });
        }
        
        const eventConfig = config.setDeviceEvent(ip, { onConnect, onDisconnect });
        res.json({
            status: 'success',
            event: eventConfig,
            message: '设备事件配置已更新'
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '配置更新失败: ' + err.message });
    }
});

app.delete('/api/device-events/:ip', (req, res) => {
    try {
        const { ip } = req.params;
        config.removeDeviceEvent(ip);
        res.json({
            status: 'success',
            message: '设备事件配置已删除'
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: '删除失败: ' + err.message });
    }
});

// 显示端代码版本检测：前端轮询此端点，public 目录下任一文件 mtime 变化即自动 reload（无需重启 APK）。
// 递归扫描整个 public 目录，避免新增 js/css 文件时漏检。
const DEFAULT_DISPLAY_VERSION_INTERVAL_MS = 30000;
const MIN_DISPLAY_VERSION_INTERVAL_MS = 5000;
const MAX_DISPLAY_VERSION_INTERVAL_MS = 300000;

function normalizeDisplayVersionInterval(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return DEFAULT_DISPLAY_VERSION_INTERVAL_MS;
    return Math.round(Math.min(MAX_DISPLAY_VERSION_INTERVAL_MS, Math.max(MIN_DISPLAY_VERSION_INTERVAL_MS, number)));
}

function getDisplayVersionConfig() {
    return {
        intervalMs: normalizeDisplayVersionInterval(config.get(
            'display.versionCheckIntervalMs',
            DEFAULT_DISPLAY_VERSION_INTERVAL_MS
        ))
    };
}

function broadcastDisplayVersionConfig() {
    const message = { type: 'displayVersionConfig', ...getDisplayVersionConfig() };
    broadcastToControls(message);
    displayClients.forEach((_, displayId) => {
        sendToDisplay(displayId, message);
    });
    return message;
}

function getDisplayVersion() {
    const publicDir = path.join(CODE_ROOT, 'src/apps/web-mediacenter/ui/public');
    let maxMtime = 0;
    const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                walk(p);
            } else {
                try {
                    const m = fs.statSync(p).mtimeMs;
                    if (m > maxMtime) maxMtime = m;
                } catch (e) { /* 文件被并发删除时跳过 */ }
            }
        }
    };
    walk(publicDir);
    return maxMtime;
}
app.get('/api/display-version', (req, res) => {
    res.json({ version: getDisplayVersion() });
});

app.get('/api/device-settings/:displayId', (req, res) => {
    try {
        const { displayId } = req.params;
        const displayData = displayClients.get(displayId);
        
        if (displayData) {
            res.json({
                status: 'success',
                settings: displayData.state,
                online: true
            });
        } else {
            let savedIp = null;
            const states = config.getAllDisplayStates();
            for (const [ip, state] of Object.entries(states)) {
                if (state.displayId === displayId) {
                    savedIp = ip;
                    break;
                }
            }
            
            if (savedIp) {
                res.json({
                    status: 'success',
                    settings: config.getDisplayStateById(displayId, savedIp),
                    online: false
                });
            } else {
                res.status(404).json({ status: 'error', message: '设备不存在' });
            }
        }
    } catch (err) {
        res.status(500).json({ status: 'error', message: '获取设置失败: ' + err.message });
    }
});

app.put('/api/device-settings/:displayId', (req, res) => {
    try {
        const { displayId } = req.params;
        const displayData = displayClients.get(displayId);
        
        if (displayData) {
            const updates = req.body;
            const validActions = ['rotation', 'fit', 'volume', 'crop', 'isPlaying'];
            
            for (const [key, value] of Object.entries(updates)) {
                if (validActions.includes(key)) {
                    displayData.state[key] = value;
                    persistDisplayState(displayData, { [key]: value });
                    
                    sendToDisplay(displayId, {
                        type: 'control',
                        action: key,
                        value: value
                    });
                }
            }
            
            res.json({
                status: 'success',
                settings: displayData.state,
                online: true
            });
        } else {
            res.status(404).json({ status: 'error', message: '设备不在线，无法修改设置' });
        }
    } catch (err) {
        res.status(500).json({ status: 'error', message: '更新设置失败: ' + err.message });
    }
});

app.post('/api/mute', (req, res) => {
    const result = muteAllDisplays();
    res.json({
        status: result ? 'success' : 'error',
        message: result ? '已静音所有显示端' : '已经是静音状态',
        isMuted: muteState.isMuted
    });
});

app.post('/api/unmute', (req, res) => {
    const result = unmuteAllDisplays();
    res.json({
        status: result ? 'success' : 'error',
        message: result ? '已取消静音所有显示端' : '当前不是静音状态',
        isMuted: muteState.isMuted
    });
});

let serverRestartScheduled = false;
function requestManagedServerRestart(delayMs = 100) {
    if (serverRestartScheduled) return;
    serverRestartScheduled = true;
    log('系统', '收到重启请求，正在关闭服务器...');

    setTimeout(() => {
        // 双进程模式下由前台启动器复用同一个 TTY 拉起新服务器；直接运行 server-app.js 时则只退出当前进程。
        if (typeof process.send === 'function') {
            try {
                process.send({ type: 'restartRequested' });
            } catch (error) {
                logError('系统', `通知启动器重启失败: ${error.message}`);
            }
        }

        wss.clients.forEach(client => {
            client.close();
        });

        tui.destroy();
        desktopLlmExecutor?.destroy();
        asr.destroy?.();
        voiceprintService.release();
        void shutdownManagedRuntimes(0);
    }, Number.isFinite(delayMs) ? Math.max(0, delayMs) : 100);
}

app.post('/api/restart', (req, res) => {
    res.once('finish', requestManagedServerRestart);
    res.once('close', requestManagedServerRestart);
    res.json({ status: 'success', message: '服务器正在重启...' });
});

let processShutdownStarted = false;
async function shutdownManagedRuntimes(exitCode) {
    if (processShutdownStarted) return;
    processShutdownStarted = true;
    try {
        await mediaLibraryManager.searchService.index.close();
        desktopLlmExecutor?.destroy();
        asr.destroy?.();
        voiceprintService.release();
        if (aascNodeConnector) {
            aascNodeConnector.stop();
            aascNodeConnector = null;
        }
        // 无论是控制端重启还是外部 SIGINT/SIGTERM，都要先释放 blessed 的 raw mode 和刷新定时器。
        tui.destroy();
        await remoteLoginSessions.stop();
        await require('../modules/chat2api/chat2api-doubao-browser-port').stopDoubaoBrowserPorts();
        await windowsTts?.configure(false);
        await chat.shutdown();
        await chatMediaGc.stop();
    } catch (error) {
        logError('Chat', `Pi Runtime关闭失败: ${error.message}`);
    } finally {
        process.exit(exitCode);
    }
}

process.once('SIGTERM', () => {
    void shutdownManagedRuntimes(143);
});
process.once('SIGINT', () => {
    void shutdownManagedRuntimes(130);
});

function getDisplayList() {
    const list = [];
    const globalVoiceVadConfig = getGlobalVoiceVadConfig();
    displayClients.forEach((data, id) => {
        const caps = data.state.capabilities || DEFAULT_CAPABILITIES;
        list.push({
            id: id,
            ip: data.ip,
            isSubDisplay: data.isSubDisplay || data.state.isSubDisplay || false,
            canvasSize: data.state.canvasSize,
            showStatusBar: normalizeDisplayStatusBarVisibility(data.state.showStatusBar),
            mmdVisible: normalizeMmdVisibility(data.state.mmdVisible),
            rotation: data.state.rotation || 0,
            browserInfo: data.state.browserInfo,
            voiceSupported: data.state.voiceSupported,
            voiceListening: data.state.voiceListening,
            cpuStatus: data.state.cpuStatus,
            voiceConversation: data.state.voiceConversation,
            vadThreshold: normalizeVadThreshold(data.state.vadThreshold),
            vadSilenceDurationMs: globalVoiceVadConfig.vadSilenceDurationMs,
            vadMinSpeechDurationMs: globalVoiceVadConfig.vadMinSpeechDurationMs,
            voiceContinuousEnabled: data.state.voiceContinuousEnabled !== false,
            gpuInference: gpuInferenceConfig.valueFor(data),
            gpuInferenceStatus: data.state.gpuInferenceStatus || null,
            voiceRecordingMode: normalizeVoiceRecordingMode(data.state.voiceRecordingMode),
            voiceCaptureMode: normalizeVoiceCaptureMode(data.state.voiceCaptureMode),
            voiceInputDeviceKey: normalizeVoiceInputDeviceKey(data.state.voiceInputDeviceKey),
            voiceCaptureStatus: data.state.voiceCaptureStatus || null,
            audioOutputDeviceKey: normalizeAudioOutputDeviceKey(data.state.audioOutputDeviceKey),
            audioOutputStatus: data.state.audioOutputStatus || null,
            capabilities: caps,
            androidControlPageSupported: caps.androidControlPage === true,
            androidControlPageOpen: caps.androidControlPage === true && data.state.androidControlPageOpen === true,
            llm: llmRouter.getDisplayStatus(id)
        });
    });
    return list;
}

function getDisplayCapabilities(displayId) {
    const displayData = displayClients.get(displayId);
    if (!displayData) return null;
    return displayData.state.capabilities || DEFAULT_CAPABILITIES;
}

function normalizeDisplayIdList(displayIds) {
    if (!Array.isArray(displayIds)) return [];
    const seen = new Set();
    const normalized = [];
    for (const displayId of displayIds) {
        if (typeof displayId !== 'string' || !displayId || seen.has(displayId)) continue;
        seen.add(displayId);
        normalized.push(displayId);
    }
    return normalized;
}

function getOnlineSelectedDisplayIds(displayIds) {
    return normalizeDisplayIdList(displayIds).filter((displayId) => displayClients.has(displayId));
}

function hasManualVoicePlayback(displayId) {
    const capabilities = getDisplayCapabilities(displayId);
    return capabilities?.voicePlayback === true;
}

function getSelectedVoiceDisplayIds(displayIds) {
    return getOnlineSelectedDisplayIds(displayIds).filter((displayId) => hasManualVoicePlayback(displayId));
}

function resolveTextVoiceTarget(originDisplayId, selectedDisplayIds) {
    const onlineSelectedIds = getOnlineSelectedDisplayIds(selectedDisplayIds);
    if (onlineSelectedIds.includes(originDisplayId) && hasManualVoicePlayback(originDisplayId)) {
        return originDisplayId;
    }
    return onlineSelectedIds.find((displayId) => hasManualVoicePlayback(displayId)) || null;
}

function buildTextVoiceRoute(originDisplayId, selectedDisplayIds) {
    const normalizedSelectedIds = normalizeDisplayIdList(selectedDisplayIds);
    const selectedVoiceDisplayIds = getSelectedVoiceDisplayIds(normalizedSelectedIds);
    return {
        selectedDisplayIds: normalizedSelectedIds,
        selectedVoiceDisplayIds,
        voiceTargetDisplayId: resolveTextVoiceTarget(originDisplayId, normalizedSelectedIds)
    };
}

function applyTextMediaRoute(media, originDisplayId, selectedDisplayIds) {
    if (!media || media.mediaType !== 'text') return media;
    const route = buildTextVoiceRoute(originDisplayId, selectedDisplayIds);
    return {
        ...media,
        ...route,
        route
    };
}

function buildTextPlaylistVoiceRoutes(selectedDisplayIds) {
    const normalizedSelectedIds = normalizeDisplayIdList(selectedDisplayIds);
    const selectedVoiceDisplayIds = getSelectedVoiceDisplayIds(normalizedSelectedIds);
    const voiceRouteByDisplayId = {};
    for (const originDisplayId of normalizedSelectedIds) {
        voiceRouteByDisplayId[originDisplayId] = {
            selectedDisplayIds: normalizedSelectedIds,
            selectedVoiceDisplayIds,
            voiceTargetDisplayId: resolveTextVoiceTarget(originDisplayId, normalizedSelectedIds)
        };
    }
    return {
        selectedDisplayIds: normalizedSelectedIds,
        selectedVoiceDisplayIds,
        voiceRouteByDisplayId
    };
}

function getSavedTextRoute(displayId, savedState) {
    const currentPlaylist = savedState?.currentPlaylist;
    if (currentPlaylist) {
        const startData = currentPlaylist.startData || {};
        const currentItem = startData.playlist?.[currentPlaylist.index];
        if (currentItem?.mediaType !== 'text') return null;
        return startData.voiceRouteByDisplayId?.[displayId] || {
            selectedDisplayIds: startData.selectedDisplayIds,
            selectedVoiceDisplayIds: startData.selectedVoiceDisplayIds,
            voiceTargetDisplayId: startData.voiceTargetDisplayId
        };
    }
    if (savedState?.currentMedia?.mediaType !== 'text') return null;
    return savedState.currentMedia.route || savedState.currentMedia;
}

function restoreTextMediaRoute(displayId, savedState) {
    const savedRoute = getSavedTextRoute(displayId, savedState);
    if (!savedRoute) {
        textMediaTtsService.clearDisplayRoute(displayId);
        return;
    }

    const route = buildTextVoiceRoute(displayId, savedRoute.selectedDisplayIds || [displayId]);
    const savedTarget = savedRoute.voiceTargetDisplayId;
    const savedSelectedVoices = normalizeDisplayIdList(savedRoute.selectedVoiceDisplayIds);
    // 目标当前离线时保留服务器此前选中的可信目标，等请求时再由 TTS 服务检查在线状态；
    // 目标已在线但手动能力被关闭时，不恢复旧目标，避免绕过当前控制端设置。
    if (!route.voiceTargetDisplayId
        && typeof savedTarget === 'string'
        && route.selectedDisplayIds.includes(savedTarget)
        && savedSelectedVoices.includes(savedTarget)
        && !displayClients.has(savedTarget)) {
        route.voiceTargetDisplayId = savedTarget;
        route.selectedVoiceDisplayIds = savedSelectedVoices;
    }
    textMediaTtsService.setDisplayRoute(displayId, route);
}

function getDisplaysWithCapability(capabilityName) {
    const result = [];
    displayClients.forEach((data, id) => {
        const caps = data.state.capabilities || DEFAULT_CAPABILITIES;
        if (caps[capabilityName] === true) {
            result.push({ id, data });
        }
    });
    return result;
}

/**
 * 获取当前真正处于 OPEN 状态且允许语音播放的显示端，供文本 TTS 在每句播放前动态选择。
 * 通用能力查询还服务于控制端展示，因此不直接改变 getDisplaysWithCapability 的既有语义。
 *
 * @returns {string[]} 可作为当前 TTS 目标的显示端 ID
 */
function getOnlineVoicePlaybackDisplayIds() {
    return getDisplaysWithCapability('voicePlayback')
        .filter(({ data }) => data.ws?.readyState === WebSocket.OPEN)
        .map(({ id }) => id);
}

/**
 * 按文本媒体相同的规则选择当前语音播放目标：优先首选显示端，
 * 首选端不可用时按服务器稳定顺序选择第一个在线语音播放端。
 *
 * @param {string|null} preferredDisplayId 首选显示端 ID
 * @returns {string|null} 当前唯一播放目标
 */
function resolveCurrentVoicePlaybackTarget(preferredDisplayId = null) {
    return resolveVoicePlaybackTarget(preferredDisplayId, getOnlineVoicePlaybackDisplayIds());
}

function rememberVoicePlaybackTarget(originDisplayId, targetDisplayId) {
    if (!originDisplayId || !targetDisplayId) return;
    voicePlaybackTargetsByOrigin.set(originDisplayId, targetDisplayId);
}

function clearVoicePlaybackTargetsForDisplay(displayId) {
    for (const [originDisplayId, targetDisplayId] of voicePlaybackTargetsByOrigin) {
        if (originDisplayId === displayId || targetDisplayId === displayId) {
            voicePlaybackTargetsByOrigin.delete(originDisplayId);
        }
    }
}

/**
 * 停止播报时优先使用本次语音会话最近实际使用的目标；
 * 该目标失效后才重新执行来源优先的动态选择，避免来源恢复后遗留备用端继续播放。
 */
function getVoicePlaybackStopTarget(originDisplayId) {
    const availableDisplayIds = getOnlineVoicePlaybackDisplayIds();
    const rememberedTarget = voicePlaybackTargetsByOrigin.get(originDisplayId);
    if (rememberedTarget && availableDisplayIds.includes(rememberedTarget)) {
        return rememberedTarget;
    }
    return resolveVoicePlaybackTarget(originDisplayId, availableDisplayIds);
}

function sendToDisplaysWithCapability(capabilityName, message) {
    const displays = getDisplaysWithCapability(capabilityName);
    for (const display of displays) {
        sendToDisplay(display.id, message);
    }
    return displays.length;
}

function getVoiceTtsPlaybackKey(displayId, playbackId) {
    return `${displayId}:${playbackId}`;
}

function normalizeVoiceTtsRepeatCount(value) {
    const count = Number(value);
    return Number.isInteger(count) && count > 0 ? count : 1;
}

function broadcastVoiceTtsPlaybackState(state, playbackId, playbackDisplayId) {
    const message = {
        type: 'voiceTtsPlaybackState',
        state,
        voiceTtsPlaybackId: playbackId,
        playbackDisplayId,
        voiceprintEnabled: config.get('voiceprint.enabled', true)
    };
    for (const { id, data } of getDisplaysWithCapability('voiceRecording')) {
        if (data.ws?.readyState === WebSocket.OPEN) sendToDisplay(id, message);
    }
}

function finishVoiceTtsPlayback(playbackDisplayId, playbackId, reason = 'finished') {
    if (!playbackDisplayId || !playbackId) return false;
    const key = getVoiceTtsPlaybackKey(playbackDisplayId, playbackId);
    const session = voiceTtsPlaybackTimers.get(key);
    if (!session) return false;
    clearTimeout(session.timer);
    voiceTtsPlaybackTimers.delete(key);
    broadcastVoiceTtsPlaybackState(reason, playbackId, playbackDisplayId);
    handleConversationConfirmationPlaybackFinished(playbackDisplayId, playbackId, reason);
    clearDisplayConversationTtsPlaybackKey(
        session.conversationDisplayId || playbackDisplayId,
        key
    );
    return true;
}

function completeVoiceTtsPlayback(playbackDisplayId, playbackId, completedCount = 1) {
    if (!playbackDisplayId || !playbackId) return false;
    const key = getVoiceTtsPlaybackKey(playbackDisplayId, playbackId);
    const session = voiceTtsPlaybackTimers.get(key);
    if (!session) return false;

    const count = normalizeVoiceTtsRepeatCount(completedCount);
    session.completedCount += count;
    if (session.completedCount < session.repeatCount) return false;
    return finishVoiceTtsPlayback(playbackDisplayId, playbackId);
}

function finishVoiceTtsPlaybacksForDisplay(playbackDisplayId) {
    const prefix = `${playbackDisplayId}:`;
    for (const key of voiceTtsPlaybackTimers.keys()) {
        if (!key.startsWith(prefix)) continue;
        const playbackId = key.slice(prefix.length);
        finishVoiceTtsPlayback(playbackDisplayId, playbackId, 'timeout');
    }
}

function startVoiceTtsPlayback(
    playbackDisplayId,
    playbackId,
    repeatCount = 1,
    conversationDisplayId = playbackDisplayId
) {
    const key = getVoiceTtsPlaybackKey(playbackDisplayId, playbackId);
    const existingSession = voiceTtsPlaybackTimers.get(key);
    if (existingSession) return;

    const timer = setTimeout(() => {
        finishVoiceTtsPlayback(playbackDisplayId, playbackId, 'timeout');
    }, VOICE_TTS_PLAYBACK_TIMEOUT_MS);
    voiceTtsPlaybackTimers.set(key, {
        timer,
        repeatCount: normalizeVoiceTtsRepeatCount(repeatCount),
        completedCount: 0,
        conversationDisplayId
    });
    const conversationKeys = displayConversationTtsPlaybackKeys.get(conversationDisplayId) || new Set();
    conversationKeys.add(key);
    displayConversationTtsPlaybackKeys.set(conversationDisplayId, conversationKeys);
    pauseDisplayConversationTimer(conversationDisplayId);
    broadcastVoiceTtsPlaybackState('started', playbackId, playbackDisplayId);
}

function prepareVoiceTtsPlayback(displayId, data) {
    if (!data || data.type !== 'tts' || data.action !== 'playAudio' || data.prefetch === true) return;
    // Windows 本地输入状态提示由来源 Node 自己暂停/恢复录音，不参与全局播放门控。
    // 如果为它创建 voiceTtsPlaybackId，Node 会收到 started 却无法按普通 TTS 回报完成，导致录音一直被远程状态阻塞。
    if (data.textInputAnnouncementId) return;
    if (!data.voiceTtsPlaybackId) {
        data.voiceTtsPlaybackId = generateCorrelationId('voice-tts');
    }
    const key = getVoiceTtsPlaybackKey(displayId, data.voiceTtsPlaybackId);
    const repeatCount = normalizeVoiceTtsRepeatCount(data.voiceTtsPlaybackRepeatCount);
    const conversationDisplayId = data.voiceConversationDisplayId || displayId;
    const session = voiceTtsPlaybackTimers.get(key);
    if (session) {
        session.repeatCount = Math.max(session.repeatCount, repeatCount);
        return;
    }

    startVoiceTtsPlayback(displayId, data.voiceTtsPlaybackId, repeatCount, conversationDisplayId);
}

let displayListDebounceTimer = null;
// 临时 render 刷新诊断默认关闭，保留埋点便于后续现场需要时重新开启。
const ENABLE_RENDER_REFRESH_DIAGNOSTICS = false;
const displayListDebug = {
    windowStartedAt: 0,
    calls: 0,
    broadcasts: 0,
    sources: new Set()
};

const SILENT_BROADCAST_TYPES = new Set(['logUpdate', 'systemStats', 'task:progress', 'task:widget_update', 'commandAck', 'videoProgress', 'audioProgress', 'playlistProgress', 'playlistCacheStatus', 'htmlProgress']);
function broadcastToControls(data) {
    const message = JSON.stringify(data);
    if (!SILENT_BROADCAST_TYPES.has(data.type)) {
        const extra = { targetId: 'all-control', source: 'server', scope: 'group' };
        if (data.correlationId) extra.correlationId = data.correlationId;
        log('WS', `>> ${data.type}${data.text ? ' "'+data.text+'"' : ''}${data.mode ? ' mode='+data.mode : ''}`, extra);
    }
    controlClients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(message);
        }
    });
}

// 声纹库变更广播：让所有显示端重拉权威库重建本地 SpeakerEmbeddingManager
function broadcastVoiceprintDbUpdated() {
    displayClients.forEach((displayData, displayId) => {
        sendToDisplay(displayId, { type: 'speakerDbUpdated' });
    });
}

function broadcastDisplayList() {
    if (ENABLE_RENDER_REFRESH_DIAGNOSTICS) {
        const now = Date.now();
        if (!displayListDebug.windowStartedAt) displayListDebug.windowStartedAt = now;
        displayListDebug.calls += 1;
        const stack = String(new Error().stack || '').split('\n');
        displayListDebug.sources.add(stack[2]?.trim() || 'unknown');
    }
    if (displayListDebounceTimer) return;
    displayListDebounceTimer = setImmediate(() => {
        displayListDebounceTimer = null;
        if (ENABLE_RENDER_REFRESH_DIAGNOSTICS) displayListDebug.broadcasts += 1;
        const list = getDisplayList();
        if (ENABLE_RENDER_REFRESH_DIAGNOSTICS) {
            const debugNow = Date.now();
            if (debugNow - displayListDebug.windowStartedAt >= 1000) {
                console.log('[显示列表] displayList 广播诊断', {
                    calls: displayListDebug.calls,
                    broadcasts: displayListDebug.broadcasts,
                    displayIds: list.map((display) => display.id),
                    sources: Array.from(displayListDebug.sources)
                });
                displayListDebug.windowStartedAt = debugNow;
                displayListDebug.calls = 0;
                displayListDebug.broadcasts = 0;
                displayListDebug.sources.clear();
            }
        }
        // 调试：打印每个显示端的 webgpu 能力
        for (const d of list) {
            if (d.capabilities.webgpu !== undefined) log('能力', `广播 displayList: ${d.id} webgpu=${d.capabilities.webgpu ? '可用' : '不可用'}`);
        }
        broadcastToControls({ type: 'displayList', list });
    });
}

// 显示端模式严格复用 Map 的连接插入顺序，不按 IP、设备名或固定设备优先级排序。
function findDisplayWithAsr() {
    const target = asrExecutorRouter.candidates().find(value => value.kind === 'display');
    return target ? { id: target.id, ws: target.display.ws } : null;
}

function findDisplayWithVoiceprint() {
    for (const [displayId, displayData] of displayClients) {
        const caps = displayData.state?.capabilities;
        const runtime = displayData.state?.gpuInferenceStatus;
        if (!gpuInferenceConfig.isEnabled(displayData) || displayData.ws?.readyState !== WebSocket.OPEN) continue;
        if (caps?.voiceprintAvailable !== true) continue;
        if (caps.nativeAudioCapture === true && (runtime?.protocolVersion !== 2 || runtime.enabled !== true || runtime.voiceprint?.ready !== true)) continue;
        return { id: displayId, ws: displayData.ws };
    }
    return null;
}

function sendAudioToDisplayAsr(display, audioBase64, requestId, requestContext = {}) {
    return new Promise((resolve, reject) => {
        const timeoutMs = 60000;
        const timer = setTimeout(() => {
            pendingDisplayAsrRequests.delete(requestId);
            reject(new Error('显示端 ASR 响应超时'));
        }, timeoutMs);

        pendingDisplayAsrRequests.set(requestId, { resolve, reject, timer, targetSocket: display.ws });
        try {
            if (displayClients.get(display.id)?.ws !== display.ws) {
                throw new Error('ASR 提供端连接已更换');
            }
            const message = {
                type: 'asrAudio',
                audioData: audioBase64,
                requestId
            };
            // 仅为输入模式传递请求级覆盖值，普通 ASR 请求继续遵循显示端全局配置。
            if (typeof requestContext.localTextInputRequireVoiceprint === 'boolean') {
                message.useVoiceprint = requestContext.localTextInputRequireVoiceprint;
            }
            const sent = sendToDisplay(display.id, message);
            if (!sent) {
                clearTimeout(timer);
                pendingDisplayAsrRequests.delete(requestId);
                reject(new Error('显示端已离线，ASR 请求发送失败'));
            }
        } catch (err) {
            clearTimeout(timer);
            pendingDisplayAsrRequests.delete(requestId);
            reject(new Error('发送音频到显示端失败: ' + err.message));
        }
    });
}

function rejectPendingDisplayAsrForSocket(socket) {
    // 重连后旧连接的 close 也可能晚到，按发送时的 socket 精确释放，避免误伤新连接。
    for (const [requestId, pending] of pendingDisplayAsrRequests) {
        if (pending.targetSocket !== socket) continue;
        pendingDisplayAsrRequests.delete(requestId);
        clearTimeout(pending.timer);
        pending.reject(new Error('显示端已离线，ASR 识别中断'));
    }
}

// 按显示端能力查找视觉推理目标；指定 displayId 时只允许选择该显示端，避免结果回错设备。
function findDisplayWithVision(capabilityName, preferredDisplayId = null, modelId = null) {
    if (preferredDisplayId) {
        const preferredDisplay = displayClients.get(preferredDisplayId);
        const preferredCaps = preferredDisplay?.state?.capabilities;
        if (preferredDisplay && preferredDisplay.ws?.readyState === WebSocket.OPEN &&
            supportsVisionModel(preferredCaps, capabilityName, modelId)) {
            return { id: preferredDisplayId, ws: preferredDisplay.ws };
        }
        return null;
    }

    for (const [displayId, displayData] of displayClients) {
        const caps = displayData.state?.capabilities;
        if (displayData.ws?.readyState === WebSocket.OPEN && supportsVisionModel(caps, capabilityName, modelId)) {
            return { id: displayId, ws: displayData.ws };
        }
    }
    return null;
}

function supportsVisionModel(capabilities, capabilityName, modelId) {
    if (capabilities?.[capabilityName] !== true) return false;
    if (capabilityName !== 'yolo11nAvailable' || !modelId || modelId === 'yolo11n') return true;
    return Array.isArray(capabilities.yoloModels) && capabilities.yoloModels.includes(modelId);
}

function sendVisionToDisplay(display, kind, imageBase64, requestId, options = {}) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            const pending = pendingDisplayVisionRequests.get(requestId);
            if (!pending) return;
            pendingDisplayVisionRequests.delete(requestId);
            const error = new Error(`显示端 ${kind.toUpperCase()} 响应超时`);
            error.code = 'VISION_TIMEOUT';
            reject(error);
        }, VISION_REQUEST_TIMEOUT_MS);

        pendingDisplayVisionRequests.set(requestId, {
            displayId: display.id,
            kind,
            resolve,
            reject,
            timer
        });

        try {
            const messageType = kind === 'ocr' ? 'visionOcr' : 'visionYolo11n';
            const message = {
                type: messageType,
                requestId,
                imageBase64
            };
            if (kind === 'ocr' && options.shortSide !== undefined) message.shortSide = options.shortSide;
            if (kind === 'yolo' && options.modelId) message.model = options.modelId;
            const sent = sendToDisplay(display.id, message);
            if (!sent) {
                clearTimeout(timer);
                pendingDisplayVisionRequests.delete(requestId);
                const error = new Error('显示端已离线，视觉请求发送失败');
                error.code = 'VISION_DISPLAY_OFFLINE';
                reject(error);
            }
        } catch (error) {
            clearTimeout(timer);
            pendingDisplayVisionRequests.delete(requestId);
            const sendError = new Error('发送视觉请求到显示端失败: ' + error.message);
            sendError.code = 'VISION_DISPLAY_SEND_ERROR';
            reject(sendError);
        }
    });
}

function rejectPendingVisionRequestsForDisplay(displayId) {
    for (const [requestId, pending] of pendingDisplayVisionRequests) {
        if (pending.displayId !== displayId) continue;
        pendingDisplayVisionRequests.delete(requestId);
        clearTimeout(pending.timer);
        const error = new Error('显示端已离线，视觉请求失败');
        error.code = 'VISION_DISPLAY_OFFLINE';
        pending.reject(error);
    }
}

// 查找支持本地 TTS 生成（ttsGeneration）的显示端，用于 tts.device='display' 路由。
// 优先使用当前请求的目标显示端，避免多个显示端连接时把任务发到错误设备。
function findDisplayWithTts(preferredDisplayId = null) {
    if (preferredDisplayId) {
        const preferredDisplay = displayClients.get(preferredDisplayId);
        const preferredCaps = preferredDisplay?.state?.capabilities;
        if (preferredDisplay && preferredCaps?.ttsGeneration) {
            return { id: preferredDisplayId, ws: preferredDisplay.ws };
        }
    }
    for (const [displayId, displayData] of displayClients) {
        const caps = displayData.state?.capabilities;
        if (caps && caps.ttsGeneration) {
            return { id: displayId, ws: displayData.ws };
        }
    }
    return null;
}

// 在线Chat/手动TTS只保序，实际上游额度由Provider入口统一控制；原生仍按设备资源调度。
function createTtsGenerationScheduler(preferredDisplayId = null, ttsOptions = {}) {
    // 对应.src/framework/tts-provider-configuration.md：业务与模板解析沿用同批配置，但不再给在线分句加并发闸门。
    const resolved = ttsProviderService.resolve({ businessType: ttsOptions.businessType || BUSINESS_TYPES.SYSTEM_BROADCAST,
        templateTts: ttsOptions.templateTts }, ttsOptions.ttsConfiguration);
    if (resolved.selection.provider !== 'system') {
        return createOrderedTaskScheduler({ orderOnly: true });
    }
    if (config.get('tts.device', 'server') !== 'display') {
        return createOrderedTaskScheduler({ concurrency: 1 });
    }
    const display = findDisplayWithTts(preferredDisplayId);
    const cpuStatus = displayClients.get(display?.id)?.state?.cpuStatus;
    return createOrderedTaskScheduler({ concurrency: getDisplayTtsConcurrency(cpuStatus) });
}

const pendingDisplayTtsRequests = new Map();
let pendingDisplayTtsRequestId = 0;
const TTS_START_ACK_TIMEOUT_MS = 3000;
const TTS_GENERATION_TIMEOUT_MS = 60000;

// 聊天 TTS 的生成可能跨越多次异步队列。每个会话只保留当前代次，
// 旧代次即使稍后完成，也不能再把音频发送到显示端或控制端。
const chatTtsGenerationStates = new Map();

function buildChatTtsConversationId({ mode = 'group', target = null, sessionId = 'default', role = null } = {}) {
    return [mode || 'group', target || '', sessionId || 'default', role || '']
        .map((value) => String(value).replaceAll('|', '%7C'))
        .join('|');
}

function beginChatTtsGeneration(conversationId) {
    const previous = chatTtsGenerationStates.get(conversationId);
    previous?.controllers?.think.abort();
    previous?.controllers?.answer.abort();
    const controllers = { think: new AbortController(), answer: new AbortController() };
    const state = {
        generation: (previous?.generation || 0) + 1,
        answerStarted: false,
        controllers
    };
    chatTtsGenerationStates.set(conversationId, state);
    return { conversationId, generation: state.generation,
        signals: { think: controllers.think.signal, answer: controllers.answer.signal } };
}

function isCurrentChatTtsGeneration(token, phase = 'answer') {
    if (!token?.conversationId) return true;
    const state = chatTtsGenerationStates.get(token.conversationId);
    if (!state || state.generation !== token.generation) return false;
    return phase !== 'think' || state.answerStarted !== true;
}

function markChatTtsAnswerStarted(token) {
    if (!token?.conversationId) return;
    const state = chatTtsGenerationStates.get(token.conversationId);
    if (state?.generation === token.generation) state.answerStarted = true;
}

function cancelChatTtsGeneration(conversationId, phase = null) {
    if (!conversationId) return;
    const state = chatTtsGenerationStates.get(conversationId) || { generation: 0, answerStarted: false };
    if (phase === 'think') {
        state.answerStarted = true;
        state.controllers?.think.abort();
    } else {
        state.controllers?.think.abort();
        state.controllers?.answer.abort();
        state.generation += 1;
        state.answerStarted = false;
    }
    chatTtsGenerationStates.set(conversationId, state);
}

function createChatTtsStopMessage(conversationId, phase = null) {
    return {
        type: 'tts',
        action: 'stop',
        chatOnly: true,
        chatTtsConversationId: conversationId,
        ...(phase ? { chatTtsPhase: phase } : {})
    };
}

function stopChatTtsPlayback({
    conversationId,
    phase = null,
    displayId = null,
    displayIds = [],
    playOnControl = false,
    sendToControl = null,
    ws = null
} = {}) {
    if (!conversationId) return;
    motionCoordinator.cancelConversation(conversationId);
    cancelChatTtsGeneration(conversationId, phase);
    const message = createChatTtsStopMessage(conversationId, phase);
    if (playOnControl) {
        const controlMessage = { type: 'stopChatTts', ...message };
        if (typeof sendToControl === 'function') sendToControl(controlMessage);
        else if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(controlMessage));
    }

    const targets = Array.isArray(displayIds) && displayIds.length > 0
        ? displayIds
        : (displayId ? [displayId] : []);
    manualChatTts.stopTargets(targets, { conversationId, phase });
    for (const targetId of targets) sendToDisplay(targetId, message);
}

// 向显示端发送 TTS 生成请求，等待 base64 WAV 回包；超时 60s
function sendTtsGenerateToDisplay(display, text, requestId, speed = 0) {
    return new Promise((resolve, reject) => {
        const pending = {
            displayId: display.id,
            resolve,
            reject,
            timer: null,
            startTimer: null,
            started: false
        };
        pending.timer = setTimeout(() => {
            if (pendingDisplayTtsRequests.get(requestId) !== pending) return;
            pendingDisplayTtsRequests.delete(requestId);
            clearTimeout(pending.startTimer);
            reject(new Error('显示端 TTS 生成超时'));
        }, TTS_GENERATION_TIMEOUT_MS);
        pending.startTimer = setTimeout(() => {
            if (pendingDisplayTtsRequests.get(requestId) !== pending || pending.started) return;
            pendingDisplayTtsRequests.delete(requestId);
            clearTimeout(pending.timer);
            reject(new Error('显示端未收到 TTS 开始生成回执'));
        }, TTS_START_ACK_TIMEOUT_MS);

        pendingDisplayTtsRequests.set(requestId, pending);

        try {
            const sent = sendToDisplay(display.id, {
                type: 'ttsGenerate',
                text: text,
                requestId: requestId,
                speed: Number.isFinite(Number(speed)) ? Math.max(-10, Math.min(10, Math.round(Number(speed)))) : 0
            });
            if (!sent) {
                clearTimeout(pending.timer);
                clearTimeout(pending.startTimer);
                pendingDisplayTtsRequests.delete(requestId);
                reject(new Error('显示端已离线，无法开始 TTS 生成'));
            }
        } catch (err) {
            clearTimeout(pending.timer);
            clearTimeout(pending.startTimer);
            pendingDisplayTtsRequests.delete(requestId);
            reject(new Error('发送 TTS 请求到显示端失败: ' + err.message));
        }
    });
}

// 带 fallback 的 TTS 生成：tts.device='display' 时优先用显示端离线合成，
// 显示端离线/错误/超时则回退服务端 tts.generateTTS；server 模式直接走服务端
async function generateTtsWithFallback(text, voice, speed, preferredDisplayId = null, options = {}) {
    text = typeof text === 'string' ? stripMarkdown(text) : text;
    if (text === '') return null;
    if (options.systemRoute !== true) {
        return ttsProviderService.generate({ text: normalizeTtsPauseText(text), voice, speed, preferredDisplayId,
            businessType: options.businessType || BUSINESS_TYPES.SYSTEM_BROADCAST, templateTts: options.templateTts,
            userText: options.userText, signal: options.signal }, { configuration: options.ttsConfiguration });
    }
    const ttsText = normalizeTtsPauseText(text);
    const ttsDevice = config.get('tts.device', 'server');
    if (ttsDevice === 'display') {
        const display = findDisplayWithTts(preferredDisplayId);
        if (display) {
            const requestId = 'tts-' + Date.now() + '-' + (++pendingDisplayTtsRequestId);
            try {
                const result = await sendTtsGenerateToDisplay(display, ttsText, requestId, speed);
                // 显示端返回 base64 WAV 直接进入内存缓存，原 URL/队列协议保持。
                const audioReference = ttsAudioCache.storeAudio(adjustWavVolume(decodeAudio(result.audioData), options.volume));
                log('TTS', '显示端生成成功 (displayId=' + display.id + ' audio=' + audioReference + ')');
                return audioReference;
            } catch (err) {
                if (err.code === 'TTS_AUDIO_CACHE_FULL') throw err;
                if (!isServerTtsEnabled()) {
                    throw new Error('服务器 TTS 已关闭，显示端生成失败: ' + err.message);
                }
                log('TTS', '显示端生成失败，回退服务端: ' + err.message);
            }
        } else {
            if (!isServerTtsEnabled()) {
                throw new Error('服务器 TTS 已关闭，且没有可用显示端');
            }
            log('TTS', '无在线支持 TTS 的显示端，回退服务端');
        }
    }
    if (!isServerTtsEnabled()) {
        throw new Error('服务器 TTS 已关闭');
    }
    return tts.generateTTS(ttsText, voice, speed, options.volume, windowsTts?.resolveUrl());
}

// 显示端语音输入的播报统一遵循文本媒体的单目标动态路由；来源显示端优先，
// 没有语音播放能力时切换到稳定顺序中的第一个可用显示端。
// TTS 生成设备和音频播放目标分离：生成仍遵循 tts.device 配置，播放目标由通用能力路由决定。
function getVoiceTtsBatchPayload(playbackOptions = {}) {
    return {
        ...(playbackOptions.batchId ? { voiceTtsBatchId: playbackOptions.batchId,
            voiceTtsBatchEnd: playbackOptions.batchEnd === true } : {}),
        ...(playbackOptions.subtitle ? { subtitle: playbackOptions.subtitle, speech: playbackOptions.subtitle.speech } : {})
    };
}

async function sendVoiceInputTts(text, playbackOptions = {}) {
    if (isRepairModeTtsSuppressed() && playbackOptions.allowRepairModeTts !== true) return 0;
    const preferredDisplayId = playbackOptions.preferredDisplayId || null;
    const initialTargetDisplayId = resolveCurrentVoicePlaybackTarget(preferredDisplayId);
    if (!initialTargetDisplayId) {
        log('TTS', '没有可用语音播放显示端，跳过语音输入 TTS');
        return 0;
    }

    const audioPath = await generateTtsWithFallback(
        text,
        undefined,
        undefined,
        initialTargetDisplayId,
        { ttsConfiguration: playbackOptions.ttsConfiguration }
    );
    if (audioPath === null) return 0;
    if (playbackOptions.shouldContinue && !playbackOptions.shouldContinue()) return 0;
    const audioUrl = `/uploads/tts/${path.basename(audioPath)}`;
    const targetDisplayId = resolveCurrentVoicePlaybackTarget(preferredDisplayId);
    if (!targetDisplayId) {
        log('TTS', 'TTS 生成完成但没有可用语音播放显示端，跳过下发');
        return 0;
    }
    const batchPayload = getVoiceTtsBatchPayload(playbackOptions);
    const message = {
        type: 'tts',
        action: 'playAudio',
        audioUrl,
        text,
        ...batchPayload,
        ...(preferredDisplayId ? { voiceConversationDisplayId: preferredDisplayId } : {})
    };
    const sent = sendToDisplay(targetDisplayId, message, {
        allowRepairModeTts: playbackOptions.allowRepairModeTts === true
    });
    if (!sent) return 0;

    rememberVoicePlaybackTarget(preferredDisplayId, targetDisplayId);
    if (typeof playbackOptions.onPlaybackStarted === 'function') {
        playbackOptions.onPlaybackStarted({
            displayId: targetDisplayId,
            playbackId: message.voiceTtsPlaybackId
        });
    }

    return 1;
}

const TEXT_INPUT_ANNOUNCEMENT_TEXTS = new Set(['已开始输入', '已结束输入']);

async function sendTextInputAnnouncement(displayId, data) {
    const requestId = String(data?.requestId || '').trim();
    const text = String(data?.text || '').trim();
    if (!displayId || !requestId || !TEXT_INPUT_ANNOUNCEMENT_TEXTS.has(text)) {
        return false;
    }

    try {
        const audioPath = await generateTtsWithFallback(text, undefined, undefined, displayId);
        if (audioPath === null) return false;
        const sent = sendToDisplay(displayId, {
            type: 'tts',
            action: 'playAudio',
            audioUrl: `/uploads/tts/${path.basename(audioPath)}`,
            text,
            textInputAnnouncementId: requestId
        }, { allowRepairModeTts: true });
        if (!sent) throw new Error('显示端已离线，无法下发状态提示');
        return true;
    } catch (error) {
        logError('TTS', `Windows 语音输入状态提示失败: ${error.message}`);
        sendToDisplay(displayId, {
            type: 'textInputAnnouncementError',
            requestId,
            message: error.message
        });
        return false;
    }
}

// 媒体文件名播报统一由服务器生成并下发，复用跨显示端 TTS 播放状态广播。
async function sendMediaNameTts(displayId, text) {
    const normalizedText = typeof text === 'string' ? text.trim() : '';
    if (!displayId || !normalizedText) return false;

    try {
        let sent = false;
        await sendVoiceTtsSentences(normalizedText, async (sentence, options) => {
            sent = await sendVoiceCommandTts(sentence, displayId, options) || sent;
        }, { conversationDisplayId: displayId });
        return sent;
    } catch (error) {
        logError('TTS', `媒体文件名播报失败: ${error.message}`);
        return false;
    }
}

// 帮助文本等较长语音内容按句串行处理，避免一次 TTS 请求携带整段长文本。
// 回调内部仍负责选择通用或控制端定向播放目标，本函数只负责分句和顺序。
async function sendVoiceTtsSentences(text, sendSentence, options = {}) {
    const conversationDisplayId = options.conversationDisplayId || null;
    const generationToken = beginDisplayConversationTtsGeneration(conversationDisplayId);
    try {
        const segments = splitSpeechSegments(text);
        const snapshot = ttsProviderService.resolve({ businessType: BUSINESS_TYPES.SYSTEM_BROADCAST });
        const provider = snapshot.selection.provider;
        // 先规范Markdown，再按供应商过滤无声片段，最后确定真实批次尾；字幕仍保留Markdown原文。
        const orderedSegments = provider === 'qwen-chat'
            ? segments.filter(segment => Boolean(filterQwenChatSpeechText(segment.text))) : segments;
        const orderedSentences = orderedSegments.map(segment => segment.text);
        if (orderedSentences.length === 0) return 0;
        const batchId = generateCorrelationId('voice-tts-batch');
        let sentCount = 0;
        for (let index = 0; index < orderedSentences.length; index++) {
            if (options.shouldContinue && !options.shouldContinue()) break;
            const sent = await sendSentence(orderedSentences[index], {
                batchId,
                batchEnd: index === orderedSentences.length - 1,
                ttsConfiguration: snapshot.configuration,
                ...options,
                subtitle: orderedSegments[index].subtitle
            });
            if (sent) sentCount++;
        }
        return sentCount;
    } finally {
        endDisplayConversationTtsGeneration(conversationDisplayId, generationToken);
    }
}

async function sendVoiceInputTtsSentences(text, preferredDisplayId = null, options = {}) {
    return sendVoiceTtsSentences(text, (sentence, playbackOptions) => sendVoiceInputTts(sentence, {
        ...playbackOptions,
        preferredDisplayId
    }), { conversationDisplayId: preferredDisplayId, ...options });
}

async function sendVoiceCommandTtsSentences(text, targetDisplayId, options = {}) {
    return sendVoiceTtsSentences(text, (sentence, playbackOptions) => sendVoiceCommandTts(
        sentence,
        targetDisplayId,
        playbackOptions
    ), { conversationDisplayId: targetDisplayId, ...options });
}

// 控制端语音播放沿用前端队列；逐段生成并发送，保持天气和搜索长播报的顺序。
async function sendControlVoiceTtsSentences(text, sendToControl, options = {}) {
    for (const { text: sentence, subtitle } of splitSpeechSegments(text)) {
        if (options.shouldContinue && !options.shouldContinue()) break;
        const audioPath = await generateTtsWithFallback(sentence);
        if (audioPath === null) break;
        if (options.shouldContinue && !options.shouldContinue()) break;
        sendToControl({
            type: 'playOnControl',
            audioUrl: `/uploads/tts/${path.basename(audioPath)}`,
            text: sentence,
            subtitle, speech: sentence
        });
    }
}

// 控制端语音命令优先按指定显示端播放，指定端不可用时沿用在线语音设备兜底规则。
async function sendVoiceCommandTts(text, targetDisplayId, playbackOptions = {}) {
    if (isRepairModeTtsSuppressed() && playbackOptions.allowRepairModeTts !== true) return false;
    const initialTargetDisplayId = resolveCurrentVoicePlaybackTarget(targetDisplayId);
    if (!initialTargetDisplayId) {
        log('TTS', '没有可用语音播放显示端，跳过控制端语音 TTS');
        return false;
    }

    const audioPath = await generateTtsWithFallback(
        text,
        undefined,
        undefined,
        initialTargetDisplayId,
        { ttsConfiguration: playbackOptions.ttsConfiguration }
    );
    if (audioPath === null) return false;
    if (playbackOptions.shouldContinue && !playbackOptions.shouldContinue()) return false;
    const actualTargetDisplayId = resolveCurrentVoicePlaybackTarget(targetDisplayId);
    if (!actualTargetDisplayId) {
        log('TTS', 'TTS 生成完成但没有可用语音播放显示端，跳过控制端语音下发');
        return false;
    }

    const message = {
        type: 'tts',
        action: 'playAudio',
        audioUrl: `/uploads/tts/${path.basename(audioPath)}`,
        text,
        ...getVoiceTtsBatchPayload(playbackOptions),
        ...(targetDisplayId ? { voiceConversationDisplayId: targetDisplayId } : {})
    };
    const sent = sendToDisplay(actualTargetDisplayId, message, {
        allowRepairModeTts: playbackOptions.allowRepairModeTts === true
    });
    if (!sent) return false;

    rememberVoicePlaybackTarget(targetDisplayId, actualTargetDisplayId);
    if (typeof playbackOptions.onPlaybackStarted === 'function') {
        playbackOptions.onPlaybackStarted({
            displayId: actualTargetDisplayId,
            playbackId: message.voiceTtsPlaybackId
        });
    }
    return true;
}

// 裁剪调试日志开关
let _cropDebugLog = false;

// URL 媒体必须至少有一个可用地址；直连地址缺失时提升同源代理地址，
// 防止 null/undefined 被持久化、转发后由显示端或浏览器发起无效请求。
function normalizeMediaBatchPayload(media) {
    if (!media || typeof media !== 'object' || Array.isArray(media)) return null;
    if (media.temp || media.type === 'base64') return media;

    const normalizeUrl = value => {
        if (typeof value !== 'string') return '';
        const url = value.trim();
        return url && !['null', 'undefined'].includes(url.toLowerCase()) ? url : '';
    };
    const directUrl = normalizeUrl(media.url);
    const fallbackUrl = normalizeUrl(media.fallbackUrl);
    const playbackUrl = directUrl || fallbackUrl;
    if (!playbackUrl) return null;

    return {
        ...media,
        url: playbackUrl,
        ...(directUrl && fallbackUrl && directUrl !== fallbackUrl ? { fallbackUrl } : {})
    };
}

/**
 * 规范化子服务器返回的播放列表。
 *
 * 子服务器媒体提供者生成的 URL 可能包含 localhost、容器地址或旧网卡地址，
 * 不能直接下发给显示端。这里使用注册表中的节点地址重写直连地址，同时保留
 * 主服务器远程代理作为第二条路径；没有任何可用地址的条目直接过滤掉。
 */
function normalizeRemotePlaylist(playlist, nodeId, nodeUrl, libraryId) {
    if (!Array.isArray(playlist)) return [];
    return playlist.map(item => {
        if (!item || typeof item !== 'object' || item.data) return item;
        const pathValue = typeof item.path === 'string' ? item.path : '';
        const directUrl = normalizeRemoteMediaUrl(
            item.directUrl || item.url,
            nodeUrl,
            libraryId,
            pathValue
        );
        const fallbackUrl = pathValue
            ? buildRemoteMediaProxyPath(nodeId, libraryId, pathValue)
            : '';
        const playbackUrl = directUrl || fallbackUrl;
        if (!playbackUrl) return null;
        return {
            ...item,
            path: pathValue,
            url: playbackUrl,
            directUrl,
            sourceNodeId: nodeId,
            sourceLibraryId: libraryId,
            sourcePath: pathValue,
            ...(directUrl && fallbackUrl && directUrl !== fallbackUrl ? { fallbackUrl } : {})
        };
    }).filter(Boolean);
}

// 夸克分享逐目录读取；远端目录仍由主服务器转成可用的媒体代理地址。
async function nextDynamicPlaylistBatch(cursor, remoteNodeId) {
    const listDirectory = remoteNodeId ? async (libraryId, dir) => {
        const result = await requestRemoteMediaLibrary({ registry: aascServerRegistry, nodeId: remoteNodeId,
            command: 'media.library.list', payload: { id: libraryId, path: dir } });
        return result.items || [];
    } : undefined;
    const batch = await playlistManager.nextDirectoryBatch(cursor, listDirectory);
    if (remoteNodeId) {
        const node = aascServerRegistry.get(remoteNodeId);
        batch.playlist = normalizeRemotePlaylist(batch.playlist, remoteNodeId, node?.url, cursor.libraryId);
    }
    batch.playlist = batch.playlist.map(item => item.mediaType === 'video' ? { ...item, ...(remoteNodeId && item.fallbackUrl ? { url: new URL(item.fallbackUrl, `${useHttps ? 'https' : 'http'}://${getLocalIP()}:${PORT}`).href, directUrl: undefined } : {}), cacheBeforePlay: true, cacheNodeId: remoteNodeId || 'main-server', cacheLibraryId: cursor.libraryId, cachePath: item.path } : item);
    return batch;
}

const dynamicPlaylistLoading = new WeakSet();
async function advanceDynamicPlaylist(displayId, data, ws) {
    const display = displayClients.get(displayId);
    const state = display?.state.currentPlaylist;
    if (!state || display.ws !== ws || state.startData?.listId !== data.listId || !state.startData.dynamicCursor || state.startData.dynamicBatch !== data.dynamicBatch || state.index !== data.index || dynamicPlaylistLoading.has(state)) return;
    dynamicPlaylistLoading.add(state);
    try {
        const batch = await nextDynamicPlaylistBatch(state.startData.dynamicCursor, state.startData.dynamicRemoteNodeId);
        if (displayClients.get(displayId)?.state.currentPlaylist !== state || displayClients.get(displayId)?.ws !== ws || state.index !== data.index || state.startData.dynamicBatch !== data.dynamicBatch) return;
        if (!batch.playlist.length) {
            sendToDisplay(displayId, { type: 'playlistDynamicEnd', listId: data.listId });
            return;
        }
        state.startData = { ...state.startData, playlist: batch.playlist, dynamicCursor: batch.cursor, dynamicBatch: (state.startData.dynamicBatch || 0) + 1 };
        state.index = 0;
        state.currentTime = 0;
        state.duration = 0;
        persistDisplayState(display, { currentPlaylist: state });
        sendToDisplay(displayId, { type: 'playlistStart', ...state.startData, resumeState: state.state });
    } catch (error) {
        if (displayClients.get(displayId)?.state.currentPlaylist === state) {
            logError('批量播放', `读取下一个目录失败: ${error.message}`);
            sendToDisplay(displayId, { type: 'playlistDynamicError', listId: data.listId });
        }
    } finally { dynamicPlaylistLoading.delete(state); }
}

function sendToDisplay(displayId, data, options = {}) {
    // 新媒体与停止/清空操作使旧目录扫描失效，避免迟到列表覆盖用户后续操作。
    if (['url', 'base64', 'media', 'playlistStart'].includes(data.type)
        || (data.type === 'control' && ['stop', 'clearMedia'].includes(data.action))
        || (data.type === 'playlistControl' && data.action === 'stop')) {
        invalidateDisplayPlaylistRequest(displayClients.get(displayId));
    }
    // 每次下发只规范化媒体副本；保留原始直连地址，HTTPS 页面仅在失败时使用代理备用地址。
    data = normalizeDisplayMediaMessage(data, useHttps);
    if (isRepairModeTtsSuppressed()
        && data.type === 'tts'
        && data.action === 'playAudio'
        && options.allowRepairModeTts !== true) {
        return false;
    }
    const displayData = displayClients.get(displayId);
    if (shouldSkipDisplayTts(displayData, options)) {
        log('TTS', `跳过睡眠显示端播报: ${displayId}`, {
            displayId,
            sleepState: displayData?.state?.sleepState,
            checkSleep: true
        });
        return false;
    }
    if (displayData && displayData.ws.readyState === WebSocket.OPEN) {
        mediaLoopService.sent(displayData, data);
        prepareVoiceTtsPlayback(displayId, data);
        if (!data.correlationId) {
            data.correlationId = generateCorrelationId(data.type || 'msg');
        }
        // 高频更新消息（每 2s）不写日志
        const isHighFreq = data.type === 'task:renderUpdate' || data.type === 'task:progress';
        const shouldLogCrop = !isHighFreq && (data.type !== 'control' || data.action !== 'crop' || _cropDebugLog);
        if (shouldLogCrop) {
            log('WS', `>> ${data.type}${data.action ? ' action='+data.action : ''}${data.url ? ' url='+data.url.substring(0,80) : ''}${data.text ? ' "'+data.text+'"' : ''}`, { displayId, source: 'server', scope: 'single', targetId: displayId, correlationId: data.correlationId });
        }
        displayData.ws.send(JSON.stringify(data));
        return true;
    }
    return false;
}

/**
 * 子服务器就绪后，主服务器只重发现有的普通播放消息，不引入新的显示端协议。
 * 单媒体重发原媒体对象，播放列表重发 playlistStart；显示端完全按原播放流程处理。
 */
function replayDisplaysForNode(node, previousNodeUrl = '') {
    let replayedCount = 0;
    displayClients.forEach((displayData, displayId) => {
        const messages = buildNormalReplayMessages(displayData.state, node, previousNodeUrl);
        messages.forEach(message => {
            updateDisplayReplayState(displayData, message);
            if (sendToDisplay(displayId, message)) replayedCount += 1;
        });
    });
    if (replayedCount > 0) {
        log('AASC', `节点 ${node.nodeId} 就绪，按正常播放流程重发 ${replayedCount} 个显示端媒体`);
    }
    return replayedCount;
}

function updateDisplayReplayState(displayData, message) {
    if (!displayData || !message) return;
    if (message.type === 'playlistStart' && displayData.state.currentPlaylist) {
        const { type: _type, resumeIndex: _resumeIndex, resumeTime: _resumeTime, resumeState: _resumeState, ...startData } = message;
        displayData.state.currentPlaylist.startData = startData;
        persistDisplayState(displayData, { currentPlaylist: displayData.state.currentPlaylist });
        return;
    }
    if (message.type === 'url' || message.type === 'base64') {
        displayData.state.currentMedia = message;
        persistDisplayState(displayData, { currentMedia: message });
    }
}

function sendDisplayRecordingToControl(session, message) {
    const socket = session?.controlSocket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
        socket.send(JSON.stringify(message));
        return true;
    } catch (error) {
        logError('录音', `录音回传控制端失败: ${error.message}`);
        return false;
    }
}

function closeDisplayRecordingSession(requestId) {
    const session = displayRecordingSessions.get(requestId);
    if (!session) return null;
    clearTimeout(session.timer);
    displayRecordingSessions.delete(requestId);
    return session;
}

function failDisplayRecordingSession(session, message, notifyDisplay = true, discard = false) {
    if (!session) return;
    sendDisplayRecordingToControl(session, {
        type: 'displayRecordingResult',
        displayId: session.displayId,
        requestId: session.requestId,
        mode: session.mode,
        completed: false,
        error: message,
        discard
    });
    if (notifyDisplay) {
        sendToDisplay(session.displayId, {
            type: 'displayRecordingRequest',
            action: 'stop',
            requestId: session.requestId,
            mode: session.mode,
            reason: message,
            discard
        });
    }
    closeDisplayRecordingSession(session.requestId);
}

function handleDisplayRecordingMessage(displayId, data) {
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const session = displayRecordingSessions.get(requestId);
    if (!session || session.displayId !== displayId) return;

    if (data.type === 'displayRecordingStatus') {
        const state = ['started', 'stopping', 'stopped', 'error'].includes(data.state)
            ? data.state
            : 'error';
        if (state === 'error') {
            failDisplayRecordingSession(session, String(data.error || '显示端录音失败'), false);
            return;
        }
        session.state = state;
        sendDisplayRecordingToControl(session, {
            type: 'displayRecordingStatus',
            displayId,
            requestId,
            mode: session.mode,
            state
        });
        return;
    }

    if (data.type === 'displayRecordingChunk') {
        const sequence = Number(data.sequence);
        const audioData = typeof data.audioData === 'string' ? data.audioData : '';
        if (session.mode !== 'realtime'
            || !Number.isInteger(sequence)
            || sequence !== session.nextSequence
            || !audioData
            || audioData.length > DISPLAY_RECORDING_CHUNK_MAX_LENGTH) {
            failDisplayRecordingSession(session, '实时录音数据块无效');
            return;
        }
        session.nextSequence += 1;
        session.lastSeenAt = Date.now();
        sendDisplayRecordingToControl(session, {
            type: 'displayRecordingChunk',
            displayId,
            requestId,
            mode: session.mode,
            sequence,
            sampleRate: Number(data.sampleRate) || 16000,
            audioData
        });
        return;
    }

    if (data.type === 'displayRecordingResult') {
        const audioData = session.mode === 'single' && typeof data.audioData === 'string'
            ? data.audioData
            : null;
        if (audioData && audioData.length > 8 * 1024 * 1024) {
            failDisplayRecordingSession(session, '单次录音文件过大');
            return;
        }
        sendDisplayRecordingToControl(session, {
            type: 'displayRecordingResult',
            displayId,
            requestId,
            mode: session.mode,
            mimeType: data.mimeType || (audioData ? 'audio/wav' : null),
            durationMs: Math.min(Math.max(Number(data.durationMs) || 0, 0), DISPLAY_RECORDING_MAX_DURATION_MS),
            completed: data.completed === true,
            audioData,
            error: data.error ? String(data.error) : null
        });
        closeDisplayRecordingSession(requestId);
    }
}

function rejectDisplayRecordingSessionsForDisplay(displayId, message) {
    for (const session of displayRecordingSessions.values()) {
        if (session.displayId !== displayId) continue;
        failDisplayRecordingSession(session, message, false);
    }
}

function rejectDisplayRecordingSessionsForControl(controlSocket, message) {
    for (const session of displayRecordingSessions.values()) {
        if (session.controlSocket !== controlSocket) continue;
        failDisplayRecordingSession(session, message);
    }
}

function getGlobalRecordingPauseState() {
    return { paused: globalRecordingPaused };
}

function broadcastGlobalRecordingPauseState() {
    const message = {
        type: 'globalRecordingPauseState',
        ...getGlobalRecordingPauseState()
    };
    broadcastToControls(message);
    displayClients.forEach((_displayData, displayId) => {
        sendToDisplay(displayId, message);
    });
}

function setGlobalRecordingPaused(paused) {
    globalRecordingPaused = paused === true;
    if (globalRecordingPaused) {
        for (const session of [...displayRecordingSessions.values()]) {
            failDisplayRecordingSession(session, '全局录音已暂停', true, true);
        }
    }
    broadcastGlobalRecordingPauseState();
    log('语音', globalRecordingPaused ? '已暂停所有录音' : '已恢复所有录音');
    return getGlobalRecordingPauseState();
}

function muteAllDisplays() {
    if (muteState.isMuted) return false;
    
    displayClients.forEach((displayData, displayId) => {
        muteState.previousVolumes.set(displayId, displayData.state.volume);
        displayData.state.volume = 0;
        sendToDisplay(displayId, {
            type: 'control',
            action: 'volume',
            value: 0
        });
    });
    
    muteState.isMuted = true;
    broadcastToControls({ type: 'muteState', isMuted: true });
    log('静音', '所有显示端已静音');
    return true;
}

function unmuteAllDisplays() {
    if (!muteState.isMuted) return false;
    
    displayClients.forEach((displayData, displayId) => {
        const previousVolume = muteState.previousVolumes.get(displayId) || 100;
        displayData.state.volume = previousVolume;
        sendToDisplay(displayId, {
            type: 'control',
            action: 'volume',
            value: previousVolume
        });
    });
    
    muteState.isMuted = false;
    muteState.previousVolumes.clear();
    broadcastToControls({ type: 'muteState', isMuted: false });
    log('静音', '所有显示端已取消静音');
    return true;
}

function getMuteState() {
    return {
        isMuted: muteState.isMuted
    };
}

function getClientIP(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        return forwarded.split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
}

function getRuntimeBridgeDeviceId(url) {
    const urlParams = new URL(url, 'http://localhost');
    return urlParams.searchParams.get('deviceId') || `device-${generateId()}`;
}

function registerRuntimeBridgeTransport(deviceId, ws) {
    if (!wsServer || !wsServer.bus || typeof wsServer.bus.registerDeviceTransport !== 'function') {
        return;
    }

    wsServer.bus.registerDeviceTransport(deviceId, {
        publishRuntimeMessage: (envelope) => {
            if (ws.readyState !== WebSocket.OPEN) {
                return false;
            }
            ws.send(JSON.stringify({
                type: 'runtimeEnvelope',
                envelope
            }));
            return true;
        }
    });
}

function unregisterRuntimeBridgeTransport(deviceId) {
    if (!wsServer || !wsServer.bus || typeof wsServer.bus.unregisterDeviceTransport !== 'function') {
        return;
    }
    wsServer.bus.unregisterDeviceTransport(deviceId);
}

function bindRuntimeBridgeTransports() {
    runtimeBridgeClients.forEach((clientWs, deviceId) => {
        registerRuntimeBridgeTransport(deviceId, clientWs);
    });
}

/**
 * 接收子服务器主动建立的 /server WebSocket 连接。
 *
 * /server 的 HTTP 请求仍由 Express 提供版本清单和代码包；只有升级为
 * WebSocket 后才进入这里。节点必须先注册，主服务器再把会话放入注册表，
 * 后续媒体索引、任务和热更新请求都通过这个会话下发。
 */
function handleAascNodeConnection(ws) {
    let registeredNodeId = null;
    let registering = false;
    const session = new AascNodeSession(ws, {
        onError: error => logError('AASC', `节点会话错误: ${error.message}`),
        onMessage: async message => {
            const handlers = {
                'node.register': handleNodeRegister,
                'node.heartbeat': handleNodeHeartbeat
            };
            const handler = handlers[message.type];
            if (!handler) return;
            await handler(message);
        }
    });

    async function handleNodeRegister(message) {
        if (registeredNodeId || registering) {
            session.close(1008, 'node already registered');
            return;
        }

        registering = true;
        try {
            const registration = normalizeNodeRegistration(message.payload);
            const previousServer = aascServerRegistry.get(registration.nodeId);
            const server = aascServerRegistry.register(registration);
            const attached = aascServerRegistry.attachConnection(server.nodeId, session);
            if (!attached) {
                throw new Error('节点连接未能加入 AASC 注册表');
            }
            registeredNodeId = server.nodeId;
            session.send('node.registered', {
                nodeId: server.nodeId,
                heartbeatTimeoutMs: AASC_HEARTBEAT_TIMEOUT_MS,
                serverTime: Date.now()
            });
            broadcastToControls({
                type: 'aascServersChanged',
                servers: getAascServerSnapshots()
            });
            log('AASC', `子服务器已注册: ${server.nodeId}`);
            replayDisplaysForNode(server, previousServer?.url || '');
        } catch (error) {
            logError('AASC', `子服务器注册失败: ${error.message}`);
            session.close(1008, 'invalid node registration');
        } finally {
            registering = false;
        }
    }

    async function handleNodeHeartbeat(message) {
        if (!registeredNodeId) return;
        const previousServer = aascServerRegistry.get(registeredNodeId);
        const server = aascServerRegistry.heartbeat(registeredNodeId, message.payload);
        if (!server) return;
        session.send('node.heartbeatAck', {
            nodeId: server.nodeId,
            lastHeartbeatAt: server.lastHeartbeatAt,
            serverTime: Date.now()
        });
        if (server.url !== previousServer?.url) {
            replayDisplaysForNode(server, previousServer?.url || '');
        }
    }

    ws.once('close', () => {
        if (!registeredNodeId) return;
        const detached = aascServerRegistry.detachConnection(registeredNodeId, session);
        if (!detached) return;
        broadcastToControls({
            type: 'aascServersChanged',
            servers: getAascServerSnapshots()
        });
        log('AASC', `子服务器已断开: ${registeredNodeId}`);
    });
}

wss.on('connection', (ws, req) => {
    // 采集令牌仅提供给同源浏览器控制端，避免其他网页经 WebSocket 读取令牌。
    try { ws.userMediaSameOrigin = new URL(req.headers.origin).host === req.headers.host; }
    catch { ws.userMediaSameOrigin = false; }
    const url = req.url || '/';

    if (url === '/server' || url.startsWith('/server?')) {
        handleAascNodeConnection(ws, req);
        return;
    }

    if (url === '/runtime-bridge' || url.startsWith('/runtime-bridge')) {
        let runtimeBridgeDeviceId = getRuntimeBridgeDeviceId(url);
        runtimeBridgeClients.set(runtimeBridgeDeviceId, ws);
        registerRuntimeBridgeTransport(runtimeBridgeDeviceId, ws);

        log('WS', `运行时桥接设备已连接: ${runtimeBridgeDeviceId}`);
        ws.send(JSON.stringify({
            type: 'runtimeBridge.connected',
            deviceId: runtimeBridgeDeviceId,
            serverTime: Date.now()
        }));

        ws.on('message', (message) => {
            try {
                const data = JSON.parse(message);

                if (data.type === 'runtimeBridge.register' && data.deviceId) {
                    if (data.deviceId !== runtimeBridgeDeviceId) {
                        runtimeBridgeClients.delete(runtimeBridgeDeviceId);
                        unregisterRuntimeBridgeTransport(runtimeBridgeDeviceId);
                        runtimeBridgeDeviceId = data.deviceId;
                        runtimeBridgeClients.set(runtimeBridgeDeviceId, ws);
                        registerRuntimeBridgeTransport(runtimeBridgeDeviceId, ws);
                        log('WS', `运行时桥接设备重新注册: ${runtimeBridgeDeviceId}`);
                    }
                    return;
                }

                if (data.type === 'runtimeEnvelope' && data.envelope) {
                    if (wsServer && wsServer.bus && typeof wsServer.bus.receiveRemoteRuntimeMessage === 'function') {
                        wsServer.bus.receiveRemoteRuntimeMessage(data.envelope);
                    }
                    return;
                }

                if (data.type === 'runtimeBridge.heartbeat') {
                    ws.send(JSON.stringify({
                        type: 'runtimeBridge.heartbeatAck',
                        time: Date.now(),
                        deviceId: runtimeBridgeDeviceId
                    }));
                }
            } catch (e) {
                logError('WS', `运行时桥接消息解析失败: ${e.message}`);
            }
        });

        ws.on('close', () => {
            runtimeBridgeClients.delete(runtimeBridgeDeviceId);
            unregisterRuntimeBridgeTransport(runtimeBridgeDeviceId);
            ws.removeAllListeners();
            log('WS', `运行时桥接设备已断开: ${runtimeBridgeDeviceId}`);
        });

        ws.on('error', (error) => {
            logError('WS', `运行时桥接设备错误(${runtimeBridgeDeviceId}): ${error.message}`);
            runtimeBridgeClients.delete(runtimeBridgeDeviceId);
            unregisterRuntimeBridgeTransport(runtimeBridgeDeviceId);
            ws.removeAllListeners();
        });

        return;
    }
    
    if (url === '/display' || url.startsWith('/display')) {
        const urlParams = new URL(url, 'http://localhost');
        const isSubDisplay = urlParams.searchParams.get('subDisplay') === 'true';
        const clientType = urlParams.searchParams.get('clientType');
        const customDisplayId = urlParams.searchParams.get('displayId');
        const displayId = customDisplayId || generateId();
        const isNodeSubDisplay = isSubDisplay && (
            clientType === 'node'
            // 兼容尚未更新、但沿用 Node 默认 ID 前缀的已部署客户端。
            || displayId.startsWith('voice-display-node-')
        );
        const clientIP = getClientIP(req);
        const savedState = config.getDisplayStateById(displayId, clientIP);

        // 浏览器刷新或重连可能复用 displayId；新连接接管前先关闭旧连接。
        const previousDisplay = displayClients.get(displayId);
        const previousState = previousDisplay?.ws?.readyState;
        if (previousDisplay && previousDisplay.ws !== ws &&
            (previousState === WebSocket.OPEN || previousState === WebSocket.CONNECTING)) {
            previousDisplay.ws.close(4001, 'replaced by newer display connection');
        }
        gomokuDisplayDemo.stopForDisplay(displayId);

        displayClients.set(displayId, {
            ws: ws,
            displayId: displayId,
            ip: clientIP,
            isSubDisplay: isSubDisplay,
            isNodeSubDisplay,
            lastSeen: Date.now(),
            state: {
                ...createDisplayState(),
                ...savedState,
                gpuInferenceStatus: null,
                showStatusBar: normalizeDisplayStatusBarVisibility(savedState?.showStatusBar),
                mmdVisible: normalizeMmdVisibility(savedState?.mmdVisible),
                dynamicFitConfig: normalizeDynamicFitConfig(savedState?.dynamicFitConfig),
                autoBlackBorders: normalizeAutoBlackBorders(savedState?.autoBlackBorders),
                blackBorderTransition: normalizeAutoBlackBorders(savedState?.blackBorderTransition),
                mediaLoop: normalizeMediaLoop(savedState?.mediaLoop),
                mediaLoopDuration: savedState?.currentPlaylist?.duration ?? savedState?.currentMediaProgress?.duration ?? 0,
                vadThreshold: normalizeVadThreshold(savedState?.vadThreshold),
                vadSilenceDurationMs: normalizeVadDuration(
                    savedState?.vadSilenceDurationMs,
                    DEFAULT_VAD_SILENCE_DURATION_MS
                ),
                vadMinSpeechDurationMs: normalizeVadDuration(
                    savedState?.vadMinSpeechDurationMs,
                    DEFAULT_VAD_MIN_SPEECH_DURATION_MS
                ),
                voiceContinuousEnabled: savedState?.voiceContinuousEnabled !== false,
                voiceRecordingMode: normalizeVoiceRecordingMode(savedState?.voiceRecordingMode),
                voiceCaptureMode: normalizeVoiceCaptureMode(savedState?.voiceCaptureMode),
                voiceInputDeviceKey: normalizeVoiceInputDeviceKey(savedState?.voiceInputDeviceKey),
                voiceCaptureStatus: savedState?.voiceCaptureStatus || null,
                audioOutputDeviceKey: normalizeAudioOutputDeviceKey(savedState?.audioOutputDeviceKey),
                audioOutputStatus: savedState?.audioOutputStatus || null,
                isSubDisplay: isSubDisplay,
                capabilities: isSubDisplay ? { ...SUB_DISPLAY_CAPABILITIES } : null
            }
        });
        llmRouter.registerDisplay(displayId, {
            capabilities: displayClients.get(displayId)?.state.capabilities || {},
            supported: false,
            ready: false
        });
        // 显示端重连时先恢复用户能力覆盖；子显示端以自身能力为基础，避免默认录音声明覆盖关闭状态。
        if (savedState?.userCapabilities) {
            const entry = displayClients.get(displayId);
            if (entry) {
                entry.state.userCapabilities = normalizeDisplayUserCapabilities(savedState.userCapabilities);
                entry.state.capabilities = mergeDisplayCapabilities(
                    isSubDisplay ? SUB_DISPLAY_CAPABILITIES : DEFAULT_CAPABILITIES,
                    entry.state.userCapabilities
                );
            }
        }
        syncDisplayConversationListeningState(displayId, 'connect');
        restoreOfflineChatSelection(displayId);
        log('连接', `显示端 ${displayId} (${clientIP})${isSubDisplay ? ' [子显示端]' : ''} 已连接，当前连接数: ${displayClients.size}`);
        
        if (wsServer) {
            wsServer.handleDisplayConnect(displayId, clientIP, ws, savedState);
        }
        
        ws.send(JSON.stringify({ type: 'serverStartTime', time: serverStartTime }));
        ws.send(JSON.stringify({ type: 'displayId', id: displayId, ip: clientIP }));
        const savedGame = gomokuGame.snapshot(displayId);
        if (savedGame) ws.send(JSON.stringify(savedGame));
        ws.send(JSON.stringify(ttsProviderWs.snapshot()));
        void chatModelTierService.sendSnapshot(ws);
        // 显示端连接时先收到服务器保存的 MMD 权威值，避免旧页面默认值覆盖持久化设置。
        ws.send(JSON.stringify({
            type: 'control',
            action: 'mmdVisibility',
            value: normalizeMmdVisibility(displayClients.get(displayId)?.state.mmdVisible)
        }));
        ws.send(JSON.stringify({
            type: 'displayStatusBarConfig',
            displayId,
            showStatusBar: normalizeDisplayStatusBarVisibility(
                displayClients.get(displayId)?.state.showStatusBar
            )
        }));
        ws.send(JSON.stringify({
            type: 'displayBackgroundGlowConfig',
            config: getDisplayBackgroundGlowConfig()
        }));
        ws.send(JSON.stringify({
            type: 'displayTtsBackgroundOpacityConfig',
            opacity: getDisplayTtsBackgroundOpacity()
        }));
        ws.send(JSON.stringify({
            type: 'serverPortConfig',
            port: getServerPortConfig(),
            success: true,
            restartRequired: false
        }));
        ws.send(JSON.stringify({ type: 'globalRecordingPauseState', paused: globalRecordingPaused }));
        ws.send(JSON.stringify({ type: 'controlThemeChanged', theme: getControlTheme() }));
        ws.send(JSON.stringify({ type: 'displayVersionConfig', ...getDisplayVersionConfig() }));
        // 先发送持久化的权威值；旧版显示端会忽略未知消息，新版 Android 显示端会据此控制原生按钮。
        ws.send(JSON.stringify({
            type: 'displayControlAccess',
            enabled: savedState?.androidControlPageOpen === true
        }));

        // 发送日志上报配置
        const reportCfg = getDisplayLogReportConfig(displayId);
        ws.send(JSON.stringify({ type: 'logReportConfig', enabled: reportCfg.enabled, level: reportCfg.level }));

        const globalVoiceVadConfig = getGlobalVoiceVadConfig();
        if (isSubDisplay) {
            const protocol = useHttps ? 'https' : 'http';
            const localIP = getLocalIP();
            ws.send(JSON.stringify({
                type: 'configUpdate',
                config: {
                    serverUrl: `${protocol}://${localIP}:${PORT}`,
                    vadThreshold: normalizeVadThreshold(displayClients.get(displayId)?.state.vadThreshold),
                    ...globalVoiceVadConfig
                }
            }));
        }

        ws.send(JSON.stringify({
            type: 'voiceVadConfig',
            threshold: normalizeVadThreshold(displayClients.get(displayId)?.state.vadThreshold),
            silenceDurationMs: globalVoiceVadConfig.vadSilenceDurationMs,
            minSpeechDurationMs: globalVoiceVadConfig.vadMinSpeechDurationMs
        }));

        ws.send(JSON.stringify(displayVoiceListeningConfig.snapshot(displayId)));

        ws.send(JSON.stringify({
            type: 'voiceRecordingConfig',
            mode: normalizeVoiceRecordingMode(displayClients.get(displayId)?.state.voiceRecordingMode)
        }));

        ws.send(JSON.stringify({
            type: 'voiceCaptureConfig',
            captureMode: normalizeVoiceCaptureMode(displayClients.get(displayId)?.state.voiceCaptureMode),
            deviceKey: normalizeVoiceInputDeviceKey(displayClients.get(displayId)?.state.voiceInputDeviceKey)
        }));

        try { gpuInferenceConfig.initialize(displayId); }
        catch (error) { logError('GPU', `设备配置迁移保存失败: ${error.message}`); }
        ws.send(JSON.stringify(gpuInferenceConfig.snapshot(displayId)));
        ws.send(JSON.stringify({
            type: 'audioOutputConfig',
            deviceKey: normalizeAudioOutputDeviceKey(displayClients.get(displayId)?.state.audioOutputDeviceKey)
        }));

        ws.send(JSON.stringify({
            type: 'asrConfig',
            device: config.get('asr.device', 'server'),
            localAsrEnabled: config.get('asr.device', 'server') === 'display',
            ...getAsrOptions()
        }));

        const ttsDevice = config.get('tts.device', 'server');
        ws.send(JSON.stringify({
            type: 'ttsConfig',
            device: ttsDevice,
            localTtsEnabled: ttsDevice === 'display'
        }));

        ws.send(JSON.stringify(
            config.createCpuConfigMessage(config.getCpuAffinityConfig())
        ));
        ws.send(JSON.stringify({
            type: 'llm.modelManifest',
            ...llmModelManifestService.createManifest()
        }));
        ws.send(JSON.stringify({
            type: 'llm.status',
            ...llmRouter.getDisplayStatus(displayId)
        }));

        // 显示端连接时推送声纹配置，避免新连接 APK 默认关闭声纹
        ws.send(JSON.stringify({
            type: 'voiceprintConfig',
            enabled: config.get('voiceprint.enabled', true),
            extraction: config.get('voiceprint.extraction', 'server'),
            threshold: config.get('voiceprint.threshold', 0.3),
            multiSpeaker: config.get('voiceprint.multiSpeaker', true),
            multiMode: config.get('voiceprint.multiMode', 'fast'),
            speakerCount: config.get('voiceprint.speakerCount', 'AUTO'),
            pauseRecordingDuringPlayback: config.get('voiceprint.pauseRecordingDuringPlayback', true),
            ...globalVoiceVadConfig,
            asrResultDetailLog: config.get('voiceprint.asrResultDetailLog', true),
            denoise: config.get('asr.denoise', false)
        }));

        // 显示端已连接，重试待转发的显示端服务
        if (taskManager) {
            taskManager.retryPendingDisplayServices(displayId);
            taskManager.retryOrphanedTasks(displayId);
            taskManager.reforwardStaleDisplayTasks(displayId);
        }

        // 连接时发送服务器端保存的用户能力覆盖（如果有），让显示端启动时就知道限制
        if (!isSubDisplay && savedState?.userCapabilities) {
            const initialCaps = mergeDisplayCapabilities(
                DEFAULT_CAPABILITIES,
                savedState.userCapabilities
            );
            ws.send(JSON.stringify({
                type: 'capabilitiesUpdated',
                capabilities: initialCaps
            }));
        }
        sendDisplayConversationState(displayId, 'connect');

        // 批量播放也必须先恢复通用显示设置；批量消息只负责恢复播放列表和断点。
        if (savedState) {
            restoreTextMediaRoute(displayId, savedState);
            const restoreState = savedState.currentPlaylist
                ? { ...savedState, currentMedia: null, currentMediaProgress: null }
                : savedState;
            ws.send(JSON.stringify(normalizeDisplayMediaMessage({
                type: 'restoreState',
                state: restoreState
            }, useHttps)));
        }

        if (savedState?.currentPlaylist) {
            ws.send(JSON.stringify(normalizeDisplayMediaMessage({
                type: 'playlistStart',
                ...savedState.currentPlaylist.startData,
                resumeIndex: savedState.currentPlaylist.index,
                resumeTime: savedState.currentPlaylist.currentTime || 0,
                resumeTextPage: savedState.currentPlaylist.currentTextPage || 0,
                resumeState: savedState.currentPlaylist.state || 'playing',
                mediaLoop: savedState.mediaLoop
            }, useHttps)));
        }
        
        broadcastDisplayList();
        
        executeDeviceEvent(clientIP, 'onConnect', displayId);
        
        ws.on('message', async (message) => {
            try {
                const displayData = displayClients.get(displayId);
                if (displayData) {
                    displayData.lastSeen = Date.now();
                }
                
                const data = JSON.parse(message);
                data.displayId = displayId;

                if (data.type === 'llm.chunk') {
                    appendLlmLogChunk(displayId, data.requestId, data.text);
                }
                const shouldSkipLlmChunkLog = data.type === 'llm.chunk';
                const logData = data.type === 'llm.completed'
                    ? { ...data, text: consumeLlmLogText(displayId, data.requestId, data.text) }
                    : data.type === 'llm.error'
                        ? { ...data, text: '', generatedChars: consumeLlmLogText(displayId, data.requestId).length }
                        : data;
                if (data.type !== 'clientLog' && data.type !== 'task:progress' && data.type !== 'commandAck' && data.type !== 'videoProgress' && data.type !== 'audioProgress' && data.type !== 'playlistProgress' && data.type !== 'playlistCacheStatus' && data.type !== 'htmlProgress' && data.type !== 'textProgress' && !shouldSkipLlmChunkLog) {
                    const logMessage = logData.type === 'asrResult'
                        ? formatAsrResultLog(
                            logData,
                            config.get('voiceprint.asrResultDetailLog', true)
                        )
                        : `<< ${logData.type}${logData.requestId ? ' requestId='+logData.requestId : ''}${logData.generatedChars !== undefined ? ' generatedChars='+logData.generatedChars : ''}${logData.chunk ? ' chunk='+logData.chunk.length : ''}${logData.isLast ? ' isLast' : ''}${logData.text ? ' "'+logData.text+'"' : ''}`;
                    log('WS', logMessage, { displayId, source: `display:${displayId}`, scope: 'single' });
                }

                if (data.type === 'asrResult') {
                    const pending = pendingDisplayAsrRequests.get(data.requestId);
                    if (pending && pending.targetSocket === ws) {
                        pendingDisplayAsrRequests.delete(data.requestId);
                        clearTimeout(pending.timer);
                        if (globalRecordingPaused) {
                            pending.resolve({ ignored: true, text: '' });
                            return;
                        }
                        if (data.text || (data.segments && data.segments.length)) {
                            pending.resolve({
                                text: data.text || '',
                                speaker: data.speaker,
                                segments: data.segments,
                                similarityScore: data.similarityScore,
                                similarityScores: data.similarityScores,
                                threshold: data.threshold,
                                asrElapsedMs: data.asrElapsedMs,
                                voiceprintElapsedMs: data.voiceprintElapsedMs
                            });
                        } else {
                            pending.reject(new Error(data.error || '显示端 ASR 识别失败'));
                        }
                    }
                    return;
                }

                if (data.type === 'visionOcrResult' || data.type === 'visionYolo11nResult') {
                    const pending = pendingDisplayVisionRequests.get(data.requestId);
                    if (!pending || pending.displayId !== displayId) return;
                    pendingDisplayVisionRequests.delete(data.requestId);
                    clearTimeout(pending.timer);
                    if (data.success === false || data.error) {
                        pending.reject(new Error(data.error || '显示端视觉推理失败'));
                    } else {
                        pending.resolve(data);
                    }
                    return;
                }

                if (data.type === 'voiceprintExtracted') {
                    const pending = pendingVoiceprintExtracts.get(data.requestId);
                    if (pending) {
                        pendingVoiceprintExtracts.delete(data.requestId);
                        clearTimeout(pending.timer);
                        if (data.embedding && Array.isArray(data.embedding) && data.embedding.length > 0) {
                            pending.resolve(data.embedding);
                        } else {
                            pending.reject(new Error(data.error || '显示端声纹提取失败'));
                        }
                    }
                    return;
                }

                // 显示端 TTS 开始生成回执：必须先于最终 ttsResult 到达。
                if (data.type === 'ttsGenerating') {
                    const pending = pendingDisplayTtsRequests.get(data.requestId);
                    if (pending) {
                        pending.started = true;
                        clearTimeout(pending.startTimer);
                    }
                    return;
                }

                // 显示端 TTS 生成回包：base64 WAV 或 error
                if (data.type === 'ttsResult') {
                    const pending = pendingDisplayTtsRequests.get(data.requestId);
                    if (pending) {
                        pendingDisplayTtsRequests.delete(data.requestId);
                        clearTimeout(pending.timer);
                        clearTimeout(pending.startTimer);
                        if (!pending.started) {
                            pending.reject(new Error('显示端未先回报 TTS 开始生成'));
                        } else if (data.audioData) {
                            pending.resolve({ audioData: data.audioData });
                        } else {
                            pending.reject(new Error(data.error || '显示端 TTS 生成失败'));
                        }
                    }
                    return;
                }

                if (llmGatewayService.handleDisplayMessage(displayId, data)) {
                    if (data.type === 'llm.status') {
                        const llmStatus = llmRouter.getDisplayStatus(displayId);
                        if (displayData) {
                            displayData.state.llmStatus = llmStatus;
                            const currentLlmCapability = displayData.state.capabilities?.llm
                                || DEFAULT_CAPABILITIES.llm;
                            const reportedLlmStatus = data.status || data;
                            displayData.state.capabilities = {
                                ...(displayData.state.capabilities || DEFAULT_CAPABILITIES),
                                llm: {
                                    ...currentLlmCapability,
                                    supported: reportedLlmStatus.supported === true,
                                    engine: reportedLlmStatus.engine || 'mnn-llm',
                                    ready: reportedLlmStatus.ready === true,
                                    selectedModelId: reportedLlmStatus.selectedModelId || null
                                }
                            };
                        }
                        broadcastToControls({
                            type: 'llm.status',
                            ...llmStatus
                        });
                        broadcastDisplayList();
                    }
                    return;
                }

                if (wsServer) {
                    const result = await wsServer.handleDisplayMessage(displayId, data, ws);
                    if (!result.success && result.reason) {
                        log('WS', `消息处理失败: ${result.reason}`);
                    }
                } else {
                    handleDisplayMessageFallback(displayId, data, ws);
                }
            } catch (e) {
                logError('错误', `解析显示端消息失败: ${e.message}`);
            }
        });

        ws.on('close', () => {
            const disconnectedIP = clientIP;
            const currentDisplay = displayClients.get(displayId);
            rejectPendingDisplayAsrForSocket(ws);
            if (currentDisplay?.ws === ws) motionCoordinator.disconnect(displayId);

            // 旧连接的 close 事件可能晚于新连接到达，不能误删当前连接。
            if (!currentDisplay || currentDisplay.ws !== ws) {
                if (wsServer) {
                    wsServer.handleDisplayDisconnect(displayId, ws);
                }
                ws.removeAllListeners();
                log('断开', `忽略过期显示端连接: ${displayId}`);
                return;
            }

            muteState.previousVolumes.delete(displayId);
            clearDisplayConversationTimer(displayId);
            displayConversationTtsGenerationTokens.delete(displayId);
            clearPendingConversationConfirmation(displayId, 'displayDisconnected');
            clearRepairMode(displayId, 'displayDisconnected');
            finishVoiceTtsPlaybacksForDisplay(displayId);
            rejectDisplayRecordingSessionsForDisplay(displayId, '显示端已断开');
            rejectDisplayCameraSessionsForDisplay(displayId, '显示端已断开');
            clearVoicePlaybackTargetsForDisplay(displayId);
            clearLlmLogBuffersForDisplay(displayId);
            gomokuDisplayDemo.stopForDisplay(displayId);
            llmGatewayService.handleDisplayDisconnect(displayId);
            manualChatTts.stop(ws);
            displayClients.delete(displayId);
            for (const [requestId, pending] of pendingDisplayTtsRequests) {
                if (pending.displayId !== displayId) continue;
                pendingDisplayTtsRequests.delete(requestId);
                clearTimeout(pending.timer);
                clearTimeout(pending.startTimer);
                pending.reject(new Error('显示端已离线，TTS 生成失败'));
            }
            for (const [requestId, pending] of pendingVoiceprintExtracts) {
                if (pending.displayId !== displayId) continue;
                pendingVoiceprintExtracts.delete(requestId);
                clearTimeout(pending.timer);
                pending.reject(new Error('显示端已离线，声纹提取失败'));
            }
            rejectPendingVisionRequestsForDisplay(displayId);
            ws.removeAllListeners();
            if (wsServer) {
                wsServer.handleDisplayDisconnect(displayId, ws);
            }
            textMediaTtsService.handleDisplayDisconnect(displayId);
            log('断开', `显示端 ${displayId} 已断开，当前连接数: ${displayClients.size}`);
            broadcastDisplayList();
            executeDeviceEvent(disconnectedIP, 'onDisconnect', displayId);
        });
    } else if (url === '/control' || url.startsWith('/control')) {
        controlClients.add(ws);
        if (wsServer) {
            wsServer.handleControlConnect(ws);
        }
        log('连接', `控制端已连接，当前连接数: ${controlClients.size}`);
        
        ws.send(JSON.stringify({ type: 'serverStartTime', time: serverStartTime }));
        ws.send(JSON.stringify(piProfileConfig.snapshot()));
        void chatModelTierService.sendSnapshot(ws);
        ws.send(JSON.stringify({ type: 'ttsAudioCacheConfig', maxMiB: ttsAudioCache.limits.maxMiB }));
        ws.send(JSON.stringify(asrLongQueueSettings.snapshot()));
        ws.send(JSON.stringify(gpuInferenceConfig.collection()));
        ws.send(JSON.stringify(serverLlmConfig.snapshot()));
        if (windowsTts) ws.send(JSON.stringify({ type: 'serverVoiceChanged', ...getServerVoiceConfig() }));
        ws.send(JSON.stringify(doubaoWebViewSettings.snapshot()));
        ws.send(JSON.stringify(remoteLoginSettings.snapshot()));
        ws.send(JSON.stringify(ttsProviderWs.snapshot()));
        ws.send(JSON.stringify({ type: 'displayList', list: getDisplayList() }));
        ws.send(JSON.stringify({ type: 'taskMediaSources', providers: mediaLibraryManager.listTaskMediaSources() }));
        // 控制端连接建立时下发权威代理配置，页面刷新或重连后无需再请求。
        ws.send(JSON.stringify(getWebProxyConfig()));
        ws.send(JSON.stringify({
            type: 'displayBackgroundGlowConfig',
            config: getDisplayBackgroundGlowConfig()
        }));
        ws.send(JSON.stringify({
            type: 'displayTtsBackgroundOpacityConfig',
            opacity: getDisplayTtsBackgroundOpacity()
        }));
        ws.send(JSON.stringify({
            type: 'serverPortConfig',
            port: getServerPortConfig(),
            success: true,
            restartRequired: false
        }));
        ws.send(JSON.stringify({
            type: 'llm.modelManifest',
            ...llmModelManifestService.createManifest({ includeIncomplete: true })
        }));
        ws.send(JSON.stringify({
            type: 'llm.statusList',
            list: llmRouter.listDisplayStatuses()
        }));
        // 控制端连接初始化时补发当前权威映射，断线重连后无需依赖本地缓存恢复配置。
        ws.send(JSON.stringify(createLlmDefaultModelMappingsMessage()));
        ws.send(JSON.stringify({ type: 'globalRecordingPauseState', paused: globalRecordingPaused }));
        ws.send(JSON.stringify({
            type: 'conversationConfirmationConfig',
            ...getConversationConfirmationConfig()
        }));
        ws.send(JSON.stringify({
            type: 'voiceConversationConfig',
            ...getVoiceConversationWindowConfig()
        }));
        ws.send(JSON.stringify({
            type: 'temporaryConversation',
            action: 'snapshot',
            conversation: getTemporaryConversationSnapshot()
        }));
        // 推送各显示端当前临时媒体信息（控制端刷新后预览数据丢失时显示占位提示）
        displayClients.forEach((dd, id) => {
            if (dd.state.lastTempMedia) {
                ws.send(JSON.stringify({
                    type: 'tempMediaInfo',
                    displayId: id,
                    ...dd.state.lastTempMedia
                }));
            }
        });
        ws.send(JSON.stringify({
            type: 'logHistory',
            entries: logBuffer.getEntries({ limit: 200 }),
            categories: logBuffer.getCategories()
        }));
        ws.send(JSON.stringify({
            type: 'systemStats',
            stats: systemMonitor.getStats()
        }));
        ws.send(JSON.stringify({ type: 'commandRouting', routing: voiceCommand.getCommandRouting() }));
        ws.send(JSON.stringify({ type: 'displayVersionConfig', ...getDisplayVersionConfig() }));
        // 发送日志上报配置（控制端需要显示端默认配置和控制端自身配置）
        ws.send(JSON.stringify({ type: 'logReportConfig', target: 'display', enabled: logReportStore.display.enabled, level: logReportStore.display.level }));
        ws.send(JSON.stringify({ type: 'logReportConfig', target: 'control', enabled: logReportStore.control.enabled, level: logReportStore.control.level }));
        // 发送日志分类屏蔽配置
        const allCats = new Set([
            ...logBuffer.getCategories(),
            ...Object.keys(LogBuffer.CATEGORY_DEVICE_MAP),
            '控制端'
        ]);
        ws.send(JSON.stringify({
            type: 'logBlocklist',
            categories: logBlocklist,
            allCategories: [...allCats].sort()
        }));

        ws.on('message', async (message) => {
            try {
                const data = JSON.parse(message);
                // 登录输入可能含密码，必须先分流，不能进入通用消息日志。
                if (data.type === 'chat2apiRemoteLogin') {
                    await remoteLoginSessions.handle(ws, data);
                    return;
                }


                if (data.type !== 'clientLog' && data.type !== 'setLogReport' && data.type !== 'setLogBlocklist') {
                    if (!data.correlationId && (data.displayId || data.type === 'mediaBatch' || data.type === 'tts')) {
                        data.correlationId = generateCorrelationId(data.type);
                    }
                    const extra = { source: 'control', scope: 'single', targetId: data.displayId || null };
                    if (data.correlationId) extra.correlationId = data.correlationId;
                    const shouldLogCrop = data.type !== 'control' || (data.action !== 'crop' && data.action !== 'controlInput') || _cropDebugLog;
                    const isWidgetRefreshAction = data.type === 'task:widget_action'
                        && data.payload?.action === 'widgetRefresh';
                    const isTaskListRequest = data.type === 'task:list';
                    if (shouldLogCrop && !isWidgetRefreshAction && !isTaskListRequest) {
                        const inputText = typeof data.text === 'string' ? data.text : data.content;
                        const textSummary = typeof inputText === 'string'
                            ? ` "${inputText.length > 500 ? `${inputText.slice(0, 500)}…` : inputText}"`
                            : '';
                        const requestSummary = data.requestId ? ` requestId=${data.requestId}` : '';
                        const modeSummary = data.mode ? ` mode=${data.mode}` : '';
                        log('WS', `<< ${data.type}${requestSummary}${data.displayId ? ' displayId='+data.displayId : ''}${modeSummary}${textSummary}`, extra);
                    }
                }

                if (data.type === 'llm.defaultModelMappings.get') {
                    ws.send(JSON.stringify(createLlmDefaultModelMappingsMessage()));
                    return;
                }

                if (data.type === 'llm.defaultModelMappings.set') {
                    try {
                        const { availableModelIds, reservedNames } = getLlmDefaultModelMappingValidationContext();
                        const result = config.normalizeLlmDefaultModelMappings(
                            data.mappings,
                            availableModelIds,
                            reservedNames
                        );
                        if (!result.ok) {
                            ws.send(JSON.stringify({
                                type: 'llm.defaultModelMappingsError',
                                message: result.message
                            }));
                            return;
                        }
                        const saved = config.set('llm.defaultModelMappings', result.value);
                        if (!saved) {
                            ws.send(JSON.stringify({
                                type: 'llm.defaultModelMappingsError',
                                message: '默认模型映射持久化失败，原配置未改变'
                            }));
                            return;
                        }
                        // 保存后广播规范化值，让多个控制端最终都以服务端结果为准。
                        broadcastToControls({
                            type: 'llm.defaultModelMappings',
                            mappings: result.value,
                            requestId: data.requestId || null
                        });
                    } catch (error) {
                        ws.send(JSON.stringify({
                            type: 'llm.defaultModelMappingsError',
                            message: `默认模型映射保存失败: ${error.message}`
                        }));
                    }
                    return;
                }

                if (data.type === 'llm.selectModel') {
                    const targetDisplayId = data.displayId;
                    const modelId = typeof data.modelId === 'string' ? data.modelId.trim() : '';
                    const targetDisplayData = displayClients.get(targetDisplayId);
                    if (!targetDisplayData) {
                        ws.send(JSON.stringify({
                            type: 'llm.modelSwitchError',
                            displayId: targetDisplayId,
                            modelId,
                            message: '显示端不存在或已断开'
                        }));
                        return;
                    }
                    if (targetDisplayData.state.capabilities?.llm?.enabled === false) {
                        ws.send(JSON.stringify({
                            type: 'llm.modelSwitchError',
                            displayId: targetDisplayId,
                            modelId,
                            message: '显示端 LLM 能力已禁用'
                        }));
                        return;
                    }
                    if (!modelId || !llmGatewayService.hasModel(modelId)) {
                        ws.send(JSON.stringify({
                            type: 'llm.modelSwitchError',
                            displayId: targetDisplayId,
                            modelId,
                            message: '模型不存在或未发布'
                        }));
                        return;
                    }
                    const requestId = generateCorrelationId('llm-model');
                    const sent = sendToDisplay(targetDisplayId, {
                        type: 'llm.selectModel',
                        requestId,
                        modelId
                    });
                    ws.send(JSON.stringify({
                        type: sent ? 'llm.modelSwitchAccepted' : 'llm.modelSwitchError',
                        displayId: targetDisplayId,
                        modelId,
                        requestId,
                        message: sent ? '模型切换已排队' : '显示端不可用'
                    }));
                    return;
                }

                if (data.type === 'updateCapabilities') {
                    const targetDisplayId = data.displayId;
                    const targetDisplayData = displayClients.get(targetDisplayId);
                    if (targetDisplayData) {
                        const requestedCapabilities = data.capabilities && typeof data.capabilities === 'object'
                            ? { ...data.capabilities }
                            : {};
                        // 只接受显示端自身 capabilities 消息声明 Android 控制端，控制端不能伪造原生能力。
                        delete requestedCapabilities.androidControlPage;
                        const userCapabilities = normalizeDisplayUserCapabilities(data.capabilities);
                        if (typeof requestedCapabilities.voiceRecognition === 'boolean') {
                            try {
                                gpuInferenceConfig.save(targetDisplayId, {
                                    ...gpuInferenceConfig.valueFor(targetDisplayData),
                                    enabled: requestedCapabilities.voiceRecognition
                                });
                            } catch (error) {
                                ws.send(JSON.stringify({ type: 'capabilitiesUpdateError', displayId: targetDisplayId, message: error.message }));
                                return;
                            }
                            delete requestedCapabilities.voiceRecognition;
                            delete userCapabilities.voiceRecognition;
                        }
                        targetDisplayData.state.capabilities = mergeDisplayCapabilities(
                            {
                                ...(targetDisplayData.state.capabilities || DEFAULT_CAPABILITIES),
                                ...requestedCapabilities
                            },
                            userCapabilities
                        );
                        llmRouter.updateDisplayStatus(targetDisplayId, {
                            capabilities: targetDisplayData.state.capabilities
                        });
                        // 保存用户覆盖值，重连后恢复
                        targetDisplayData.state.userCapabilities = userCapabilities;
                        if (targetDisplayData.state.capabilities.cameraCapture !== true) {
                            stopDisplayCameraSessionsForDisplay(targetDisplayId);
                        }
                        syncDisplayConversationListeningState(targetDisplayId, 'control');
                        sendToDisplay(targetDisplayId, {
                            type: 'capabilitiesUpdated',
                            capabilities: targetDisplayData.state.capabilities
                        });
                        ws.send(JSON.stringify({
                            type: 'capabilitiesUpdated',
                            displayId: targetDisplayId,
                            capabilities: targetDisplayData.state.capabilities
                        }));
                        if (config) {
                            persistDisplayState(targetDisplayData, {
                                capabilities: targetDisplayData.state.capabilities,
                                userCapabilities
                            });
                        }
                        broadcastDisplayList();
                        log('能力', `控制端更新显示端 ${targetDisplayId} 能力`);
                    } else {
                        ws.send(JSON.stringify({
                            type: 'capabilitiesUpdateError',
                            displayId: targetDisplayId,
                            message: '显示端不存在或已断开'
                        }));
                    }
                } else if (data.type === 'setAndroidControlPage') {
                    const targetDisplayId = typeof data.displayId === 'string' ? data.displayId : '';
                    const targetDisplayData = displayClients.get(targetDisplayId);
                    if (!targetDisplayData) {
                        ws.send(JSON.stringify({
                            type: 'displayControlAccessError',
                            displayId: targetDisplayId,
                            message: '显示端不存在或已断开'
                        }));
                        return;
                    }
                    try {
                        const result = androidControlPageAccess.set(targetDisplayData, data.enabled);
                        targetDisplayData.state.androidControlPageOpen = result.enabled;
                        broadcastToControls({
                            type: 'displayControlAccessUpdated',
                            displayId: targetDisplayId,
                            enabled: result.enabled
                        });
                        broadcastDisplayList();
                    } catch (error) {
                        ws.send(JSON.stringify({
                            type: 'displayControlAccessError',
                            displayId: targetDisplayId,
                            message: error.message
                        }));
                    }
                } else if (wsServer) {
                    const result = await wsServer.handleControlMessage(data, ws);
                    if (!result.success && result.reason) {
                        log('WS', `消息处理失败: ${result.reason}`);
                    }
                } else {
                    await handleControlMessageFallback(data, ws);
                }
            } catch (e) {
                logError('错误', `解析控制端消息失败: ${e.message}`);
            }
        });
        
        ws.on('close', () => {
            remoteLoginSessions.disconnect(ws);
            rejectDisplayRecordingSessionsForControl(ws, '控制端已断开');
            rejectDisplayCameraSessionsForControl(ws);
            manualChatTts.stop(ws);
            gomokuDisplayDemo.stopForControl(ws);
            controlClients.delete(ws);
            ws.removeAllListeners();
            if (wsServer) {
                wsServer.handleControlDisconnect(ws);
            }
            log('断开', `控制端已断开，当前连接数: ${controlClients.size}`);
        });
    }
    
    ws.on('error', (error) => {
        logError('错误', `WebSocket错误: ${error.message}`);
    });
});

/**
 * 统一处理显示端的一条最终语音输入。
 *
 * 新版显示端由 /api/asr/recognize 直接调用这里，旧版显示端发送的
 * voiceInput WebSocket 消息也复用这里，确保去重、声纹门控和唤醒逻辑只有一份。
 */
function shouldIgnoreVoiceInputDuringTts() {
    // 未启用声纹时默认过滤 TTS 回声；用户确认设备具备硬件回声抑制后可显式放行。
    return !config.get('voiceprint.enabled', true)
        && config.get('voiceprint.acceptVoiceInputDuringTtsWithoutVoiceprint', false) !== true
        && voiceTtsPlaybackTimers.size > 0;
}

function processDisplayVoiceInput(displayId, data, ws = null) {
    const displayData = displayClients.get(displayId);
    const text = normalizeAsrText(data?.text);
    if (globalRecordingPaused) return { handled: true, ignoredDuringGlobalPause: true };
    if (!displayData || !text) return { handled: false, reason: 'display-or-text-missing' };

    const voiceprintEnabledNow = config.get('voiceprint.enabled', true);
    if (!voiceprintEnabledNow) {
        // 声纹关闭期间不积累历史命中，重新开启后不能误用关闭前的缓存。
        sameSpeakerVoiceInputDeduplicator.clear();
    }

    const deduplication = voiceprintEnabledNow
        ? sameSpeakerVoiceInputDeduplicator.check({
            displayId,
            speaker: data.speaker,
            text,
            isFinal: data.isFinal,
            speechStartAt: data.speechStartAt,
            speechEndAt: data.speechEndAt
        }, Date.now())
        : { isDuplicate: false };
    if (deduplication.isDuplicate) {
        log('语音', `同一注册声纹跨显示端重复 ASR 已抑制: speaker=${data.speaker} 主来源=${deduplication.duplicateOfDisplayId} 当前来源=${displayId} textSimilarity=${deduplication.textSimilarity?.toFixed(3) || '1.000'} text=${JSON.stringify(text)}`);
        return { handled: true, duplicate: true };
    }

    const speakerPayload = voiceprintEnabledNow && data.speaker !== undefined
        ? { speaker: data.speaker }
        : {};
    if (data.similarityScore !== undefined) speakerPayload.similarityScore = data.similarityScore;
    if (Array.isArray(data.similarityScores)) speakerPayload.similarityScores = data.similarityScores;
    if (data.threshold !== undefined) speakerPayload.threshold = data.threshold;

    if (!isRepairModePasswordInput(displayId)) {
        broadcastToControls({
            type: 'voiceInput',
            displayId,
            text,
            isFinal: data.isFinal,
            fullText: data.fullText || text,
            ...speakerPayload
        });
    }

    // 声纹未注册/未匹配时不触发唤醒、对话或命令，但不能撤销已经回传控制端的文字。
    if (voiceprintEnabledNow && data.speaker !== undefined && data.speaker === null) {
        log('语音', `未识别到声纹，仅回传控制端不处理: "${text}" similarityScore=${formatVoiceprintScore(data.similarityScore)} threshold=${formatVoiceprintScore(data.threshold)}`);
        return { handled: true, unmatched: true };
    }

    // TTS 可能在另一台显示端播放；即使录音端刚好有一段 ASR 已在途中，也不能让播报回声继续进入命令处理。
    if (shouldIgnoreVoiceInputDuringTts()) {
        if (!isRepairModePasswordInput(displayId)) {
            log('语音', `TTS 播报期间忽略显示端 ${displayId} 的在途语音: "${text}"`);
        }
        return { handled: true, ignoredDuringTts: true };
    }

    if (data.isFinal && ['awaitingPassword', 'active'].includes(repairModeStates.get(displayId)?.state)) {
        void handleRepairModeDisplayInput(displayId, data.text.trim());
        return { handled: true, repairMode: true };
    }

    // 构造 voiceCommand 消息转发到控制端处理链路，复用 LLM/命令解析/执行逻辑。
    if (!data.isFinal) return { handled: true };

    const conversation = handleDisplayConversationInput(displayId, text);
    const conversationActive = ['activeGroup', 'activePrivate'].includes(conversation.state?.state);
    const oneShotGroup = conversation.event?.oneShotGroup === true;
    const temporaryConversationActive = conversation.state?.windowType === 'temporary';
    log('语音', `voiceCommand门控 displayId=${displayId} state=${conversation.state?.state || 'unknown'} accepted=${conversation.accepted} event=${conversation.event?.type || 'none'} conversationActive=${conversationActive} oneShotGroup=${oneShotGroup} text=${JSON.stringify(text)}`);
    if (!conversation.accepted) {
        log('语音', `显示端 ${displayId} 当前等待唤醒，忽略普通语音`);
        return { handled: true, waitingWake: true };
    }
    if (conversation.event?.type !== 'input') return { handled: true };

    handleControlMessageFallback({
        type: 'voiceCommand',
        text,
        displayId,
        conversationActive,
        oneShotGroup,
        temporaryConversation: temporaryConversationActive,
        temporaryConversationId: temporaryConversationActive ? temporaryConversation.id : null,
        ...speakerPayload
    }, ws || displayData.ws);
    return { handled: true, command: true };
}

function formatVoiceprintScore(value) {
    const score = Number(value);
    return Number.isFinite(score) ? score.toFixed(3) : 'null';
}

async function handleChatModelTierMessage(ws, data) {
    if (data.type === 'cancelChatImage') {
        chatImageControllers.get(data.messageId)?.abort();
        return;
    }
    if (data.type === 'getChatModelTierConfig') {
        await chatModelTierService.sendSnapshot(ws, { requestId: data.requestId });
        return;
    }
    try {
        await chatModelTierService.update(data);
    } catch (error) {
        await chatModelTierService.sendSnapshot(ws, {
            requestId: data.requestId, success: false, message: error.message
        });
    }
}

function handleDisplayMessageFallback(displayId, data, ws) {
    if (data.type === 'gpuInferenceStatus') {
        const display = displayClients.get(displayId);
        if (display?.ws !== ws || !data.status || typeof data.status !== 'object') return;
        display.state.gpuInferenceStatus = data.status;
        broadcastToControls({ type: 'gpuInferenceStatus', displayId, status: data.status });
        return;
    }
    if (data.type === 'displayQuickControl') {
        if (displayClients.get(displayId)?.ws !== ws) return;
        const command = require('../modules/media/display-quick-control').normalizeQuickControl(data, displayId);
        if (command?.type === 'voiceCommand') {
            // 快速播放是明确的文件搜索，文件名包含“天气”等词时不能误触发语音指令。
            void voiceCommand.handlePlayCommand(command.text, displayId, {
                onResult: async message => {
                    if (displayClients.get(displayId)?.ws === ws) ws.send(JSON.stringify({ type: 'displayQuickControlResult', message }));
                }
            }).catch(error => {
                logError('快捷播放', error.message);
                if (displayClients.get(displayId)?.ws === ws) ws.send(JSON.stringify({ type: 'displayQuickControlResult', message: '搜索失败，请稍后重试' }));
            });
        } else if (command) void handleControlMessageFallback(command, ws);
        return;
    }
    if (['displayPlaylistRequest', 'displayPlaylistCancel'].includes(data.type)) {
        void handleDisplayPlaylistRequest(displayId, data, ws);
        return;
    }
    if (data.type === 'chatAction') {
        if (displayClients.get(displayId)?.ws !== ws) return;
        void motionCoordinator.handle(displayId, data).catch(error => logError('动作', error.message));
        return;
    }
    if (['getChatModelTierConfig', 'setChatModelTierSelection', 'cancelChatImage'].includes(data.type)) {
        if (displayClients.get(displayId)?.ws !== ws) return;
        void handleChatModelTierMessage(ws, data);
        return;
    }
    if (['setControlThemeConfig', 'setDisplayBackgroundGlowConfig', 'setDisplayTtsBackgroundOpacityConfig'].includes(data.type)) {
        // 连接身份由服务端登记；旧 WebSocket 不得更改全局显示参数。
        if (displayClients.get(displayId)?.ws !== ws) return;
        const handlers = {
            setControlThemeConfig: handleDisplayThemeConfig,
            setDisplayBackgroundGlowConfig: saveDisplayBackgroundGlowConfig,
            setDisplayTtsBackgroundOpacityConfig: saveDisplayTtsBackgroundOpacity
        };
        handlers[data.type](data, ws);
        return;
    }
    if (['setChatTtsSelection', 'getChatTtsConfig', 'getTtsProviderVoices', 'previewTtsVoice'].includes(data.type)) {
        // 显示端入口已把 displayId 覆盖为登记身份；它属于传输上下文，不是快选业务字段。
        // 只隔离这一字段，其它未知字段仍交给原白名单拒绝，避免放宽显示端写入权限。
        const { displayId: transportDisplayId, ...selectionData } = data;
        void ttsProviderWs.handle(ws, selectionData);
        return;
    }
    if (data.type === 'playlistNeedNext') { void advanceDynamicPlaylist(displayId, data, ws); return; }
    if (data.type === 'playlistCacheStatus') {
        if (displayClients.get(displayId)?.ws === ws && ['caching', 'progress', 'ready', 'error', 'cancelled'].includes(data.status)) broadcastToControls({ type: 'playlistCacheStatus', status: data.status, message: String(data.message || '').slice(0, 200), fileName: String(data.fileName || '').slice(0, 200), received: Math.max(0, Number(data.received) || 0), total: Math.max(0, Number(data.total) || 0), phase: String(data.phase || '').slice(0, 20), cacheNodeId: String(data.cacheNodeId || '').slice(0, 200), cacheLibraryId: String(data.cacheLibraryId || '').slice(0, 200), cachePath: String(data.cachePath || '').slice(0, 2048) });
        return;
    }
    if (displayVoiceListeningConfig.handle(data, ws, displayId)) return;
    const displayData = displayClients.get(displayId);
    if (data.type === 'backgroundMediaStatus') {
        const valid = ['loading', 'playing', 'paused', 'sleeping', 'stopped', 'blocked', 'error'];
        if (displayData?.ws === ws && valid.includes(data.status)
            && data.url === (displayData.state.backgroundMedia?.url || '')) {
            const status = { status: data.status, message: typeof data.message === 'string' ? data.message.slice(0, 120) : '' };
            displayData.state.backgroundMediaStatus = status;
            broadcastToControls({ type: 'backgroundMediaStatus', displayId, ...status });
        }
        return;
    }
    if (data.type === 'getChatContextUsage') {
        if (displayData?.ws === ws) chatContextUsage.handle(ws, data, displayId);
        return;
    }

    // 清空后在途的旧进度不能重新写入空状态，也不能令控制端恢复已停止的列表。
    const mediaReportTypes = ['videoProgress', 'audioProgress', 'htmlProgress', 'playlistProgress',
        'tempMediaInfo', 'textProgress', 'playStateReport'];
    if (displayData?.state.currentMedia === null && !displayData.state.currentPlaylist
        && mediaReportTypes.includes(data.type)) return;
    mediaLoopService.report(displayData, data);

    if (data.type === 'mmdVisibilityRequest') {
        const result = updateDisplayMmdVisibility(displayData, data.visible);
        if (!result.ok) sendMmdVisibilityError(ws, displayId, result.message);
        return;
    }

    if (data.type === 'displayChatVisibility') {
        handleDisplayChatVisibility(displayId, data);
        return;
    }

    if (data.type === 'gameRecover') {
        if (displayData?.ws !== ws) return;
        const game = gomokuGame.snapshot(displayId);
        if (data.requestId) {
            ws.send(JSON.stringify({ type: 'gameRecoverResult', requestId: data.requestId,
                snapshot: game, pendingRequestId: pendingGameMoves.get(displayId)?.requestId || null }));
        } else if (game) ws.send(JSON.stringify(game));
        return;
    }

    if (data.type === 'gameView') {
        if (displayData?.ws !== ws) return;
        const visible = data.visible === true;
        const operation = visible ? '恢复显示' : '退出显示';
        const result = gomokuGame.apply(displayId,
            { game: '五子棋', actor: 'User', operation, args: [] },
            { expectedVersion: Number(data.revision) });
        if (!result.ok) {
            ws.send(JSON.stringify({ type: 'gameError', code: result.code,
                revision: gomokuGame.snapshot(displayId)?.revision || null }));
        }
        return;
    }

    if (data.type === 'gameMove') {
        // 点击只代表当前显示端的 User 操作，绝不信任客户端传入的操作者或目标显示端。
        if (displayData?.ws !== ws) return;
        const requestId = typeof data.requestId === 'string' ? data.requestId.slice(0, 80) : null;
        if (!requestId) {
            ws.send(JSON.stringify({ type: 'gameError', code: '请求编号无效' }));
            return;
        }
        const processing = pendingGameMoves.get(displayId);
        if (processing) {
            const message = processing.requestId === requestId
                ? { type: 'gameMoveResult', requestId, status: 'processing' }
                : { type: 'gameError', requestId, code: '棋步处理中' };
            ws.send(JSON.stringify(message));
            return;
        }
        const currentGame = gomokuGame.snapshot(displayId);
        if (data.gameId && data.gameId !== currentGame?.gameId) {
            ws.send(JSON.stringify({ type: 'gameError', requestId, code: '棋局已变化' }));
            return;
        }
        const expectedVersion = Number(data.revision);
        const result = Number.isSafeInteger(expectedVersion)
            ? gomokuGame.apply(displayId, { game: '五子棋', actor: 'User', operation: '落子',
                args: [data.coordinate] }, { expectedVersion, source: 'displayClick' })
            : { ok: false, code: '版本无效' };
        if (!result.ok) {
            ws.send(JSON.stringify({ type: 'gameError', requestId, code: result.code,
                revision: gomokuGame.snapshot(displayId)?.revision || null }));
            if (result.code === '版本过期') {
                const current = gomokuGame.snapshot(displayId);
                if (current) ws.send(JSON.stringify(current));
            }
            return;
        }
        const move = { requestId };
        pendingGameMoves.set(displayId, move);
        ws.send(JSON.stringify({ type: 'gameMoveResult', requestId, status: 'processing' }));
        void (async () => {
            try {
                const session = chat.getSession();
                await handleChatMessage({
                    content: result.gm,
                    displayContent: `棋盘点击 ${result.message.coordinate}`,
                    displayId,
                    voiceOriginDisplayId: displayId,
                    routeVoiceToPreferredDisplay: true,
                    mode: session.mode || 'group',
                    target: session.privateTarget || null,
                    sessionId: session.privateSessionId || 'default',
                    internalGameUpdate: true,
                    sendToControl: message => {
                        broadcastToControls(message);
                        sendToDisplay(displayId, message);
                    }
                });
            } catch (error) {
                logError('Game', `点击落子后 AI 处理失败: ${error.message}`);
            } finally {
                // 发给当前连接，保证断线重连的页面也能结束对应的请求锁。
                if (pendingGameMoves.get(displayId) === move) pendingGameMoves.delete(displayId);
                const snapshot = gomokuGame.snapshot(displayId);
                sendToDisplay(displayId, { type: 'gameMoveResult', requestId, status: 'complete',
                    gameId: snapshot?.gameId || null, revision: snapshot?.revision || null });
            }
        })();
        return;
    }

    if (data.type === 'chatMessage') {
        void handleChatMessageRequest(data, { displayId, ws });
        return;
    }

    if (data.type === 'tts' && data.action === 'play') {
        if (displayData?.ws !== ws) return;
        void playManualChatTts(data, ws, { sourceDisplayId: displayId });
        return;
    }
    if (data.type === 'tts' && data.action === 'stop') {
        if (displayData?.ws !== ws) return;
        manualChatTts.stop(ws);
        // 显示端只停止自身队列，不取消共享会话在其它播放端的生成代次。
        sendToDisplay(displayId, { type: 'tts', action: 'stop',
            ...(data.chatOnly && typeof data.chatTtsConversationId === 'string' ? {
                chatOnly: true, chatTtsConversationId: data.chatTtsConversationId,
                ...(data.chatTtsPhase ? { chatTtsPhase: data.chatTtsPhase } : {})
            } : {}) });
        return;
    }

    if (handleTextMediaDisplayMessage({
        displayId,
        data,
        displayData,
        persistDisplayState,
        broadcastToControls
    })) return;
    
    if (data.type === 'heartbeat') {
        return;
    } else if (data.type === 'canvasSize' && displayData) {
        displayData.state.canvasSize = { width: data.width, height: data.height };
        broadcastDisplayList();
    } else if (data.type === 'browserInfo' && displayData) {
        displayData.state.browserInfo = {
            userAgent: data.userAgent,
            browserName: data.browserName,
            browserVersion: data.browserVersion,
            os: data.os,
            deviceType: data.deviceType,
            screenWidth: data.screenWidth,
            screenHeight: data.screenHeight,
            devicePixelRatio: data.devicePixelRatio,
            featureSupport: data.featureSupport
        };
        broadcastDisplayList();
    } else if (data.type === 'videoProgress') {
        const progress = normalizePlaybackProgress(data.currentTime, data.duration);
        if (displayData && progress) {
            updateDisplayPlaybackProgress(displayData, { currentMediaProgress: progress });
        }
        broadcastToControls({
            displayId: displayId,
            type: 'videoProgress',
            currentTime: data.currentTime,
            duration: data.duration
        });
    } else if (data.type === 'audioProgress') {
        // 音频进度与视频进度分开命名，避免控制端误把音频当作视频媒体处理。
        const progress = normalizePlaybackProgress(data.currentTime, data.duration);
        if (displayData && progress) {
            updateDisplayPlaybackProgress(displayData, { currentMediaProgress: progress });
        }
        broadcastToControls({
            displayId: displayId,
            type: 'audioProgress',
            currentTime: data.currentTime,
            duration: data.duration
        });
    } else if (data.type === 'htmlProgress') {
        // html 播放进度（滚动比例 + 缩放倍数）转发到控制端
        broadcastToControls({
            displayId: displayId,
            type: 'htmlProgress',
            scrollProgress: data.scrollProgress,
            scale: data.scale,
            mode: data.mode,
            loop: data.loop
        });
    } else if (data.type === 'controlScreenshot') {
        // 控制模式截图（html-to-image / getDisplayMedia / none）转发到控制端
        broadcastToControls({
            displayId: displayId,
            type: 'controlScreenshot',
            mode: data.mode,
            dataUrl: data.dataUrl,
            width: data.width,
            height: data.height
        });
    } else if (data.type === 'playlistProgress') {
        const active = displayData?.state.currentPlaylist;
        if (active?.startData?.dynamicCursor && (data.listId !== active.startData.listId || data.dynamicBatch !== active.startData.dynamicBatch)) return;
        let currentPlaylistItems = [];
        if (displayData && displayData.state.currentPlaylist) {
            const previousIndex = displayData.state.currentPlaylist.index;
            currentPlaylistItems = displayData.state.currentPlaylist.startData?.playlist || [];
            displayData.state.currentPlaylist.index = data.index;
            displayData.state.currentPlaylist.state = data.state;
            // 文本列表不使用媒体秒数，按页面和句子断点恢复；字段缺失时保留旧版本兼容语义。
            if (data.mediaType === 'text') {
                displayData.state.currentPlaylist.currentTextPage = Number.isFinite(data.pageIndex) ? data.pageIndex : 0;
                displayData.state.currentPlaylist.currentTextPageTotal = Number.isFinite(data.pageTotal) ? data.pageTotal : 0;
                displayData.state.currentPlaylist.currentTextSentence = Number.isFinite(data.sentenceIndex) ? data.sentenceIndex : 0;
                displayData.state.currentPlaylist.currentTextSentenceTotal = Number.isFinite(data.sentenceTotal) ? data.sentenceTotal : 0;
                displayData.state.currentPlaylist.currentTextFormat = data.format || null;
            }
            const progress = normalizePlaybackProgress(data.currentTime, data.duration);
            if (progress) {
                displayData.state.currentPlaylist.currentTime = progress.currentTime;
                displayData.state.currentPlaylist.duration = progress.duration;
            } else if (previousIndex !== data.index) {
                displayData.state.currentPlaylist.currentTime = 0;
                displayData.state.currentPlaylist.duration = 0;
            }
            if (data.state === 'finished' || data.state === 'stopped') {
                displayData.state.currentPlaylist = null;
                persistDisplayState(displayData, { currentPlaylist: null });
            } else if (!displayData.state.currentPlaylist.temp) {
                updateDisplayPlaybackProgress(displayData, {
                    currentPlaylist: displayData.state.currentPlaylist
                }, data.state === 'paused' || previousIndex !== data.index);
            }
        }
        broadcastToControls({
            displayId: displayId,
            type: 'playlistProgress',
            listId: data.listId,
            index: data.index,
            total: data.total,
            state: data.state,
            fileName: data.fileName,
            url: data.url,
            mediaType: data.mediaType,
            tempPreviewKey: currentPlaylistItems[data.index || 0]?.tempPreviewKey,
            width: data.width,
            height: data.height,
            currentTime: data.currentTime,
            duration: data.duration,
            pageIndex: data.pageIndex,
            pageTotal: data.pageTotal,
            sentenceIndex: data.sentenceIndex,
            sentenceTotal: data.sentenceTotal,
            format: data.format
        });
    } else if (data.type === 'tempMediaInfo') {
        broadcastToControls({
            displayId: displayId,
            type: 'tempMediaInfo',
            fileName: data.fileName,
            mediaType: data.mediaType,
            width: data.width,
            height: data.height
        });
    } else if (data.type === 'sleepStateReport' && displayData) {
        // 睡眠状态上报：存到 state（getState/device-settings 可返回）并转发控制端，供睡眠卡片按钮显示
        displayData.state.sleepState = data.sleepState;
        if (typeof data.playbackIntent === 'boolean' && displayData.state.sleepPlaybackIntent !== data.playbackIntent) {
            displayData.state.sleepPlaybackIntent = data.playbackIntent;
            persistDisplayState(displayData, { sleepPlaybackIntent: data.playbackIntent });
        }
        broadcastToControls({
            displayId: displayId,
            type: 'sleepStateReport',
            sleepState: data.sleepState
        });
    } else if (data.type === 'playStateReport' && displayData) {
        // 播放状态上报：显示端上报真实 isPlaying（播放/暂停命令、显示新媒体、重连恢复后），
        // 持久化后重连 restoreState 据此恢复，避免控制端暂停的视频重连后自动播放
        displayData.state.isPlaying = data.isPlaying;
        persistDisplayState(displayData, { isPlaying: data.isPlaying });
        const progress = normalizePlaybackProgress(data.currentTime, data.duration);
        if (progress && !displayData.state.currentPlaylist) {
            updateDisplayPlaybackProgress(
                displayData,
                { currentMediaProgress: progress },
                data.isPlaying === false
            );
        }
        broadcastToControls({
            displayId: displayId,
            type: 'playStateReport',
            isPlaying: data.isPlaying
        });
    } else if (data.type === 'mediaNameTts' && displayData) {
        // 文件名播报由服务器统一生成，sendToDisplay 会创建播放状态并广播给其他录音显示端。
        void sendMediaNameTts(displayId, data.text);
    } else if (data.type === 'textInputAnnouncement' && displayData) {
        // Windows 本地输入的开始/结束提示必须回到请求来源端，避免播报到其他显示端。
        void sendTextInputAnnouncement(displayId, data);
    } else if (data.type === 'voiceConversationTtsFinished' && displayData) {
        // 该事件负责兼容旧显示端；确认提示使用带 playbackId 的完成回执计时。
        handleVoiceConversationTtsFinished(displayId, displayData);
    } else if (data.type === 'voiceTtsPlaybackFinished' && displayData) {
        completeVoiceTtsPlayback(displayId, data.voiceTtsPlaybackId, data.completedCount);
    } else if (data.type === 'voiceVadNoiseResult' && displayData) {
        // 底噪检测只回传统计结果，不进入 ASR、唤醒或内置指令处理链路。
        broadcastToControls({
            type: 'voiceVadNoiseResult',
            displayId,
            requestId: data.requestId || null,
            durationMs: data.durationMs,
            sampleCount: data.sampleCount,
            averageRms: data.averageRms,
            peakRms: data.peakRms,
            p95Rms: data.p95Rms,
            recommendedThreshold: normalizeVadThreshold(data.recommendedThreshold),
            error: data.error || null
        });
    } else if (['displayCameraDevices', 'displayCameraStatus', 'displayCameraFrame', 'displayCameraResult'].includes(data.type)) {
        handleDisplayCameraMessage(displayId, data);
    } else if (['displayRecordingStatus', 'displayRecordingChunk', 'displayRecordingResult'].includes(data.type)) {
        // 显示端录音数据只进入对应的临时会话，不进入 ASR、声纹或广播链路。
        handleDisplayRecordingMessage(displayId, data);
    } else if (data.type === 'audioInputDevices' && displayData) {
        const devices = normalizeAudioInputDevices(data.devices);
        displayData.state.capabilities = mergeDisplayCapabilities(
            {
                ...(displayData.state.capabilities || DEFAULT_CAPABILITIES),
                audioInputDevices: devices
            },
            displayData.state.userCapabilities
        );
        broadcastToControls({ type: 'audioInputDevices', displayId, devices });
        broadcastDisplayList();
        log('录音', `显示端 ${displayId} 输入设备列表已更新: webview=${devices.webview.length}, native=${devices.native.length}`);
    } else if (data.type === 'audioOutputDevices' && displayData) {
        const devices = normalizeAudioOutputDevices(data.devices);
        displayData.state.capabilities = mergeDisplayCapabilities(
            {
                ...(displayData.state.capabilities || DEFAULT_CAPABILITIES),
                audioOutputDevices: devices
            },
            displayData.state.userCapabilities
        );
        broadcastToControls({ type: 'audioOutputDevices', displayId, devices });
        broadcastDisplayList();
        log('播放', `显示端 ${displayId} 输出设备列表已更新: ${devices.length} 个`);
    } else if (data.type === 'audioOutputStatus' && displayData) {
        const status = {
            state: typeof data.state === 'string' ? data.state.slice(0, 32) : 'unknown',
            requestedDeviceKey: normalizeAudioOutputDeviceKey(data.requestedDeviceKey),
            actualDevice: normalizeAudioOutputDevice(data.actualDevice),
            routingMode: typeof data.routingMode === 'string' ? data.routingMode.slice(0, 40) : 'default',
            fallback: data.fallback === true,
            error: typeof data.error === 'string' ? data.error.slice(0, 300) : null,
            fallbackReason: typeof data.fallbackReason === 'string' ? data.fallbackReason.slice(0, 300) : null
        };
        displayData.state.audioOutputStatus = status;
        broadcastToControls({ type: 'audioOutputStatus', displayId, ...status });
        broadcastDisplayList();
    } else if (data.type === 'voiceCaptureStatus' && displayData) {
        const actualDevice = normalizeAudioInputDevice(data.actualDevice);
        const status = {
            state: typeof data.state === 'string' ? data.state.slice(0, 32) : 'unknown',
            captureMode: normalizeVoiceCaptureMode(data.captureMode),
            requestedDeviceKey: normalizeVoiceInputDeviceKey(data.requestedDeviceKey),
            actualDevice,
            sampleRate: Number.isInteger(data.sampleRate) ? data.sampleRate : null,
            fallback: data.fallback === true,
            error: typeof data.error === 'string' ? data.error.slice(0, 300) : null,
            fallbackReason: typeof data.fallbackReason === 'string' ? data.fallbackReason.slice(0, 300) : null
        };
        displayData.state.voiceCaptureStatus = status;
        broadcastToControls({ type: 'voiceCaptureStatus', displayId, ...status });
        broadcastDisplayList();
    } else if (data.type === 'voiceInput' && displayData) {
        // 兼容旧版显示端主动回传 voiceInput；新版显示端由 ASR HTTP 入口直接调用同一处理函数。
        processDisplayVoiceInput(displayId, data, ws);
    } else if (data.type === 'voiceStatus' && displayData) {
        displayData.state.voiceSupported = data.supported;
        displayData.state.voiceListening = data.listening;
        broadcastDisplayList();
    } else if (data.type === 'cpuStatus' && displayData) {
        const cpuStatus = normalizeDisplayCpuStatus(data.status);
        if (!cpuStatus) {
            log('能力', `忽略显示端 ${displayId} 的非法 CPU 状态`);
            return;
        }
        displayData.state.cpuStatus = cpuStatus;
        broadcastToControls({
            type: 'cpuStatusUpdated',
            displayId,
            cpuStatus
        });
        broadcastDisplayList();
        log('能力', `显示端 ${displayId} CPU 状态已更新，TTS 槽位=${cpuStatus.tts.totalCoreCount}`);
    } else if (data.type === 'capabilities' && displayData) {
        const incomingCapabilities = data.capabilities && typeof data.capabilities === 'object'
            ? { ...data.capabilities }
            : {};
        incomingCapabilities.games = Array.isArray(incomingCapabilities.games)
            ? incomingCapabilities.games.filter(name => name === '五子棋').slice(0, 1) : [];
        if (Object.prototype.hasOwnProperty.call(incomingCapabilities, 'audioInputDevices')) {
            incomingCapabilities.audioInputDevices = normalizeAudioInputDevices(incomingCapabilities.audioInputDevices);
        }
        if (Object.prototype.hasOwnProperty.call(incomingCapabilities, 'audioOutputDevices')) {
            incomingCapabilities.audioOutputDevices = normalizeAudioOutputDevices(incomingCapabilities.audioOutputDevices);
        }
        displayData.state.capabilities = mergeDisplayCapabilities(
            incomingCapabilities,
            displayData.state.userCapabilities
        );
        // 重连后恢复用户手动覆盖的能力值
        if (displayData.state.userCapabilities) {
            Object.assign(
                displayData.state.capabilities,
                normalizeDisplayUserCapabilities(displayData.state.userCapabilities)
            );
        }
        llmRouter.updateDisplayStatus(displayId, {
            capabilities: displayData.state.capabilities
        });
        syncDisplayConversationListeningState(displayId, 'capabilities');
        // 将合并后的能力通知显示端，让显示端根据限制调整行为
        sendToDisplay(displayId, {
            type: 'capabilitiesUpdated',
            capabilities: displayData.state.capabilities
        });
        sendToDisplay(displayId, {
            type: 'displayControlAccess',
            enabled: displayData.state.capabilities.androidControlPage === true
                && displayData.state.androidControlPageOpen === true
        });
        var diag = data.capabilities._webgpuDiag ? ' [' + data.capabilities._webgpuDiag + ']' : '';
        log('能力', '显示端 ' + displayId + ' webgpu=' + (data.capabilities.webgpu ? '可用' : '不可用') + ', webgl=' + (data.capabilities.webgl ? '可用' : '不可用') + diag);
        broadcastDisplayList();
    } else if (data.type === 'commandAck' && displayData) {
        const ackCorrelationId = data.correlationId || generateCorrelationId('ack');
        const ackMsg = {
            type: 'commandAck',
            displayId: displayId,
            commandType: data.commandType,
            success: data.success,
            details: data.details,
            timestamp: data.timestamp,
            correlationId: ackCorrelationId
        };
        if (data.extraData) {
            ackMsg.extraData = data.extraData;
        }
        broadcastToControls(ackMsg);
    }
}

function handleDisplayCameraMessage(displayId, data) {
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    const session = displayCameraSessions.get(requestId);
    if (!session || session.displayId !== displayId) return;
    const display = displayClients.get(displayId);
    if (display?.state.capabilities?.cameraCapture !== true) {
        sendDisplayCameraToControl(session, {
            type: 'displayCameraStatus',
            requestId,
            state: 'stopped'
        });
        closeDisplayCameraSession(requestId);
        return;
    }
    if (['displayCameraFrame', 'displayCameraResult'].includes(data.type)
        && !isCameraPayloadWithinLimit(data.imageBase64)) {
        sendDisplayCameraToControl(session, {
            type: 'displayCameraStatus',
            requestId,
            state: 'error',
            error: '摄像头图片超过大小限制'
        });
        if (data.type === 'displayCameraResult') closeDisplayCameraSession(requestId);
        return;
    }
    sendDisplayCameraToControl(session, {
        type: data.type,
        requestId,
        state: data.state,
        error: data.error || null,
        devices: Array.isArray(data.devices) ? data.devices : undefined,
        mimeType: data.mimeType || 'image/jpeg',
        imageBase64: data.imageBase64
    });
    if (data.type === 'displayCameraDevices' || data.type === 'displayCameraResult'
        || data.state === 'stopped' || data.state === 'error') {
        closeDisplayCameraSession(requestId);
    }
}

/**
 * 处理控制端和显示端发送的统一聊天消息。
 *
 * WSViewBindServer 启用后，控制端消息会先经过注册的 handler 再进入
 * handleControlMessageFallback；旧 WebSocket 分支则直接在显示端消息处理器
 * 中收到同一种消息。两条入口必须共用这里的实现，否则控制端消息会被记录
 * 但不会真正调用 LLM，前端就只能看到“发送成功但没有回复”。
 */
async function handleChatMessageRequest(data, { displayId, ws }) {
    const isDisplayChatSource = Boolean(displayId && displayClients.get(displayId)?.ws === ws);
    const sessionSnapshot = chat.getSession();
    const requestedMode = data.mode || sessionSnapshot.mode || 'group';
    const requestedTarget = requestedMode === 'private'
        ? (data.target || sessionSnapshot.privateTarget || null)
        : null;
    const requestedSessionId = data.sessionId || sessionSnapshot.privateSessionId || 'default';
    const chatTtsConversationId = data.chatTtsConversationId || buildChatTtsConversationId({
        mode: requestedMode,
        target: requestedTarget,
        sessionId: requestedSessionId,
        role: requestedMode === 'role' ? data.role : null
    });
    const targetDisplayId = data.displayId || displayId || null;
    const targetDisplayIds = Array.isArray(data.displayIds) ? data.displayIds : [];
    const playOnControl = data.playOnControl === true || sessionSnapshot.playOnControl === true;
    const sendChatUpdate = (message) => {
        ws.send(JSON.stringify(message));
        if (isDisplayChatSource) {
            broadcastToControls({
                ...message,
                displayId
            });
        }
    };
    try {
        // 新一轮聊天在服务端也立即使旧一轮失效；即使旧客户端未先发送 stop，
        // 迟到的 TTS 生成回包也不会再进入播放队列。
        stopChatTtsPlayback({
            conversationId: chatTtsConversationId,
            displayId: targetDisplayId,
            displayIds: targetDisplayIds,
            playOnControl,
            sendToControl: sendChatUpdate
        });
        const chatTtsToken = beginChatTtsGeneration(chatTtsConversationId);

        // Agent 消息显式使用 assistantType；旧控制端只发 mode=role 时继续兼容。
        const isAgentMessage = data.assistantType === 'agent' ||
            (!data.assistantType && data.mode === 'role');
        if (isAgentMessage) {
            if (Array.isArray(data.attachments) && data.attachments.length) {
                sendChatUpdate({ type: 'chatResponse', requestId: data.requestId, success: false, error: '当前Agent入口尚不支持附件，请切换普通LLM聊天' });
                return;
            }
            if (Array.isArray(data.images) && data.images.length > 0) {
                sendChatUpdate({
                    type: 'chatResponse',
                    requestId: data.requestId,
                    success: false,
                    error: 'Agent 暂不支持图片输入'
                });
                return;
            }
            const preferredDisplayId = targetDisplayIds[0] || targetDisplayId || null;
            const agentTtsOptions = ttsProviderService.snapshot({ businessType: BUSINESS_TYPES.AGENT_REPLY,
                templateTts: chat.getTemplateByName(data.templateTarget || data.role)?.tts,
                userText: data.displayContent || data.content });
            const agentTtsStream = createAgentTtsStream({
                playOnControl,
                displayId: targetDisplayId,
                displayIds: targetDisplayIds,
                ttsScheduler: createTtsGenerationScheduler(preferredDisplayId, agentTtsOptions),
                splitIntoSentences: chat.splitIntoSentences,
                stripMarkdown,
                generateTTS: (text) => generateTtsWithFallback(text, undefined, undefined, preferredDisplayId, agentTtsOptions),
                sendToControl: (ttsMessage) => ws.send(JSON.stringify(ttsMessage)),
                sendToDisplay,
                chatTtsConversationId,
                isTtsCurrent: () => isCurrentChatTtsGeneration(chatTtsToken, 'answer'),
                isTtsSuppressed: isRepairModeTtsSuppressed,
                onError: (error) => logError('Chat', `Agent TTS生成失败: ${error.message}`)
            });
            if (!data.role) {
                sendChatUpdate({ type: 'roleError', message: 'Agent 消息缺少角色' });
                return;
            }
            // 角色名来自前端输入：先确认存在，避免对不存在的角色静默建孤儿目录。
            if (!aiRoles.list().some(r => r.name === data.role)) {
                sendChatUpdate({ type: 'roleError', message: '角色不存在' });
                return;
            }
            await aiRoles.chat(data.role, data.content, {
                requestId: data.requestId,
                onStatus: () => {
                    broadcastToControls({ type: 'roleList', roles: aiRoles.list() });
                },
                onChunk: (chunk, message, requestId) => {
                    sendChatUpdate({ type: 'chatChunk', requestId: requestId || data.requestId, chunk, message });
                    agentTtsStream.onChunk(chunk);
                },
                onComplete: (message, history, requestId) => {
                    sendChatUpdate({ type: 'chatResponse', requestId: requestId || data.requestId, success: true, message, history });
                    void agentTtsStream.onComplete(message);
                },
                onError: (error) => sendChatUpdate({
                    type: 'chatResponse',
                    requestId: data.requestId,
                    success: false,
                    error: error instanceof Error ? error.message : error
                })
            });
            return;
        }

        await handleChatMessage({
            requestId: data.requestId,
            content: data.content,
            images: data.images,
            attachments: data.attachments,
            displayContent: data.displayContent || data.content,
            displayId: targetDisplayId,
            sourceDisplayId: isDisplayChatSource ? displayId : null,
            displayIds: targetDisplayIds,
            playOnControl,
            templateTarget: data.templateTarget || data.target,
            mode: requestedMode,
            target: requestedTarget,
            sessionId: requestedSessionId,
            chatTtsConversationId,
            chatTtsToken,
            // 控制端临时页签沿用服务端唯一临时会话；旧客户端只发 mode 时也兼容识别。
            temporaryConversation: data.temporaryConversation === true || data.mode === 'temporary',
            temporaryConversationId: data.temporaryConversationId || null,
            sendToControl: (msg) => {
                sendChatUpdate(msg);
            }
        });
    } catch (err) {
        logError('Chat', `处理失败: ${err.message}`);
        sendChatUpdate({
            type: 'chatResponse',
            requestId: data.requestId,
            success: false,
            error: err.message
        });
    }
}

const { createBilibiliListService } = require('../modules/media/bilibili-list-service');
const bilibiliListService = createBilibiliListService({ config, broadcast: broadcastToControls, fetchCollection: fetchBilibiliCollection, fetchMetadata: id => defaultMetadata(id, bilibiliHttp) });
const { createShareFoldersService } = require('../modules/media/share-folders-service');
const shareFoldersService = createShareFoldersService({ config, broadcast: broadcastToControls });
const { createTaskMediaCollections } = require('../modules/media/task-media-collections');
const taskMediaCollections = createTaskMediaCollections({ config, broadcast: broadcastToControls });

async function handleControlMessageFallback(data, ws) {
    if (data.type === 'getUserMediaCaptureToken') {
        if (!ws.userMediaSameOrigin) { ws.send(JSON.stringify({ type: 'userMediaCaptureToken', error: '仅同源控制端可读取采集凭据' })); return; }
        let token = String(config.get('media.userMediaCaptureToken', '') || '');
        if (!/^[a-f0-9]{64}$/.test(token)) {
            token = require('node:crypto').randomBytes(32).toString('hex');
            if (!config.set('media.userMediaCaptureToken', token)) { ws.send(JSON.stringify({ type: 'userMediaCaptureToken', error: '保存采集凭据失败' })); return; }
        }
        ws.send(JSON.stringify({ type: 'userMediaCaptureToken', token }));
        return;
    }
    if (['taskMediaCollectionsGet', 'taskMediaFolderCreate', 'taskMediaFolderDelete', 'taskMediaAdd', 'taskMediaMove', 'taskMediaRemove'].includes(data.type)) { taskMediaCollections.handle(ws, data); return; }
    if (['shareFoldersGet', 'shareFolderCreate', 'shareFolderMove', 'shareFolderDelete', 'quarkCookieSet', 'bilibiliCookieSet'].includes(data.type)) { shareFoldersService.handle(ws, data); return; }
    if (['bilibiliCollectionGet', 'bilibiliListGet', 'bilibiliListAdd', 'bilibiliListRemove'].includes(data.type)) { await bilibiliListService.handle(ws, data); return; }
    // 代理配置属于控制端全局设置，不依赖 displayId，提前处理并直接返回。
    if (data.type === 'getWebProxyConfig') {
        ws.send(JSON.stringify(getWebProxyConfig()));
        return;
    }
    if (data.type === 'setWebProxyList') {
        try {
            webProxySettings.setList({ webProxies: data.webProxies });
            broadcastToControls(getWebProxyConfig());
        } catch (error) {
            ws.send(JSON.stringify({ type: 'webProxyConfigError', message: error.message }));
        }
        return;
    }
    if (data.type === 'setProviderProxy') {
        try {
            webProxySettings.setProvider({ sourceId: data.sourceId, proxyId: data.proxyId });
            broadcastToControls(getWebProxyConfig());
        } catch (error) {
            ws.send(JSON.stringify({ type: 'webProxyConfigError', message: error.message }));
        }
        return;
    }
    if (chatContextUsage.handle(ws, data)) return;
    if (data.type === 'gameDemoStart' || data.type === 'gameDemoStop') {
        const displayId = typeof data.displayId === 'string' ? data.displayId : '';
        const result = isLoopbackAddress(ws?._socket?.remoteAddress)
            ? data.type === 'gameDemoStart'
                ? gomokuDisplayDemo.start(ws, displayId, data.size === undefined ? 15 : data.size, {
                    delayMs: data.delayMs,
                    resultPauseMs: data.resultPauseMs,
                    winner: data.winner
                })
                : gomokuDisplayDemo.stop(displayId, ws)
            : { ok: false, code: '演示仅允许本机控制连接' };
        ws.send(JSON.stringify({ type: 'gameDemoResult', action: data.type, ...result }));
        return;
    }
    if (['getChatModelTierConfig', 'setChatModelTierSelection', 'cancelChatImage'].includes(data.type)) {
        await handleChatModelTierMessage(ws, data);
        return;
    }
    if (['getChatProfilesConfig', 'chatProfilesSave', 'chatProfileSwitch', 'switchProfile'].includes(data.type)) {
        await piProfileConfig.handle(ws, data);
        return;
    }
    if (['setTtsProviderConfig', 'getTtsProviderVoices', 'previewTtsVoice'].includes(data.type)) {
        await ttsProviderWs.handle(ws, data);
        return;
    }
    if (displayVoiceListeningConfig.handle(data, ws)) return;
    const displayId = data.displayId;
    const displayData = displayClients.get(displayId);

    // 清空是一次媒体操作，沿用控制消息；提前返回，避免扩展下方的配置分支链。
    if (data.type === 'control' && data.action === 'clearMedia') {
        if (!displayData) {
            ws.send(JSON.stringify({ type: 'mediaClearResult', displayId, success: false,
                message: '显示端不在线，无法清空媒体' }));
            return;
        }
        try {
            const emptyState = {
                currentMedia: null, currentPlaylist: null, currentMediaProgress: null,
                currentTextProgress: null, lastTempMedia: null, isPlaying: false
            };
            // 先保存；失败时保持旧媒体与面板，避免刷新后又恢复刚刚清空的内容。
            persistDisplayState(displayData, emptyState, { requireSave: true });
            Object.assign(displayData.state, emptyState);
            textMediaTtsService.clearDisplayRoute(displayId);
            sendToDisplay(displayId, { type: 'control', action: 'clearMedia' });
            broadcastToControls({ type: 'mediaClearResult', displayId, success: true });
        } catch (error) {
            logError('媒体', `清空显示端 ${displayId} 媒体失败: ${error.message}`);
            ws.send(JSON.stringify({ type: 'mediaClearResult', displayId, success: false,
                message: '清空媒体失败，请重试' }));
        }
        return;
    }

    if (data.type === 'setTtsAudioCacheConfig') {
        // 此配置属于服务器进程，不能被显示端消息或指定目标端绕过控制端权限。
        if (!controlClients.has(ws)) return;
        try {
            const maxMiB = normalizeAudioCacheMaxMiB(data.maxMiB);
            if (!config.set('tts.audioCacheMaxMiB', maxMiB)) {
                throw new Error('音频缓存容量保存失败，请重试');
            }
            ttsAudioCache.configure(maxMiB);
            broadcastToControls({ type: 'ttsAudioCacheConfig', maxMiB, requestId: data.requestId, success: true });
            log('配置', `TTS音频缓存上限已更新为 ${maxMiB}MiB`);
        } catch (error) {
            ws.send(JSON.stringify({
                type: 'ttsAudioCacheConfig', maxMiB: ttsAudioCache.limits.maxMiB,
                requestId: data.requestId, success: false, message: error.message
            }));
        }
        return;
    }

    if (data.type === 'chatMessage') {
        await handleChatMessageRequest(data, { displayId, ws });
        return;
    }

    if (data.type === 'setGlobalRecordingPause') {
        if (typeof data.paused !== 'boolean') {
            ws.send(JSON.stringify({
                type: 'globalRecordingPauseError',
                message: 'paused 必须是布尔值'
            }));
            return;
        }
        globalRecordingPaused = data.paused === true;
        const state = setGlobalRecordingPaused(globalRecordingPaused);
        ws.send(JSON.stringify({
            type: 'globalRecordingPauseState',
            ...state
        }));
        return;
    }

    if (data.type === 'updateDisplayVersionConfig') {
        const intervalMs = normalizeDisplayVersionInterval(data.intervalMs);
        config.set('display.versionCheckIntervalMs', intervalMs);
        broadcastDisplayVersionConfig();
        log('配置', `显示端代码检测间隔已更新为 ${intervalMs}ms`);
        return;
    }

    if (data.type === 'setDisplayStatusBarConfig') {
        const displayId = typeof data.displayId === 'string' ? data.displayId : '';
        const displayData = displayClients.get(displayId);
        const currentVisible = normalizeDisplayStatusBarVisibility(
            displayData?.state.showStatusBar
                ?? config.getDisplayStateById(displayId || null)?.showStatusBar
        );
        if (!displayData || typeof data.showStatusBar !== 'boolean') {
            ws.send(JSON.stringify({
                type: 'displayStatusBarConfigError',
                displayId,
                showStatusBar: currentVisible,
                message: !displayData ? '显示端不存在或已断开' : 'showStatusBar 必须是布尔值'
            }));
            return;
        }

        try {
            const showStatusBar = normalizeDisplayStatusBarVisibility(data.showStatusBar);
            persistDisplayState(displayData, { showStatusBar });
            displayData.state.showStatusBar = showStatusBar;
            const message = { type: 'displayStatusBarConfig', displayId, showStatusBar };
            sendToDisplay(displayId, message);
            broadcastToControls({ type: 'displayStatusBarConfigChanged', ...message });
            broadcastDisplayList();
            log('配置', `显示端 ${displayId} 状态栏显示已${showStatusBar ? '开启' : '关闭'}`);
        } catch (error) {
            logError('配置', `保存显示端 ${displayId} 状态栏配置失败: ${error.message}`);
            ws.send(JSON.stringify({
                type: 'displayStatusBarConfigError',
                displayId,
                showStatusBar: currentVisible,
                message: '状态栏配置保存失败'
            }));
        }
        return;
    }

    if (data.type === 'setDisplayBackgroundGlowConfig') {
        if (!controlClients.has(ws)) return;
        saveDisplayBackgroundGlowConfig(data, ws);
        return;
    }

    if (data.type === 'setDisplayTtsBackgroundOpacityConfig') {
        if (!controlClients.has(ws)) return;
        saveDisplayTtsBackgroundOpacity(data, ws);
        return;
    }

    if (data.type === 'setServerPortConfig') {
        if (!controlClients.has(ws)) return;
        const currentPort = getServerPortConfig();
        if (serverRestartScheduled) {
            ws.send(JSON.stringify({
                type: 'serverPortConfigError',
                port: currentPort,
                message: '服务端正在重启，暂时不能修改端口'
            }));
            return;
        }
        const validation = config.validateServerPort(data.port);
        if (!validation.ok) {
            ws.send(JSON.stringify({
                type: 'serverPortConfigError',
                port: currentPort,
                message: validation.message
            }));
            return;
        }

        try {
            if (!config.set('server.port', validation.port)) {
                ws.send(JSON.stringify({
                    type: 'serverPortConfigError',
                    port: getServerPortConfig(),
                    message: '服务器端口保存失败'
                }));
                return;
            }
            const restartRequired = validation.port !== PORT;
            broadcastServerPortConfig({
                type: 'serverPortConfig',
                port: validation.port,
                success: true,
                restartRequired
            });
            log('配置', `服务器监听端口已保存为 ${validation.port}${restartRequired ? '，即将重启' : ''}`);
            if (restartRequired) requestManagedServerRestart(1000);
        } catch (error) {
            logError('配置', `保存服务器端口失败: ${error.message}`);
            ws.send(JSON.stringify({
                type: 'serverPortConfigError',
                port: getServerPortConfig(),
                message: '服务器端口保存失败'
            }));
        }
        return;
    }

    if (data.type === 'setVoiceCaptureConfig') {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'voiceCaptureConfigError',
                displayId,
                message: '显示端不存在或已断开'
            }));
            return;
        }
        const captureMode = normalizeVoiceCaptureMode(data.captureMode);
        const deviceKey = normalizeVoiceInputDeviceKey(data.deviceKey);
        displayData.state.voiceCaptureMode = captureMode;
        displayData.state.voiceInputDeviceKey = deviceKey;
        persistDisplayState(displayData, {
            voiceCaptureMode: captureMode,
            voiceInputDeviceKey: deviceKey
        });
        const message = {
            type: 'voiceCaptureConfig',
            displayId,
            captureMode,
            deviceKey
        };
        sendToDisplay(displayId, message);
        broadcastToControls({ type: 'displayVoiceCaptureConfigChanged', ...message });
        ws.send(JSON.stringify(message));
        broadcastDisplayList();
        log('录音', `显示端 ${displayId} 采集方式已更新: mode=${captureMode}, device=${deviceKey}`);
        return;
    }

    if (data.type === 'requestAudioInputDevices') {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'audioInputDevicesError',
                displayId,
                message: '显示端不存在或已断开'
            }));
            return;
        }
        if (!sendToDisplay(displayId, { type: 'requestAudioInputDevices' })) {
            ws.send(JSON.stringify({
                type: 'audioInputDevicesError',
                displayId,
                message: '显示端当前不可用'
            }));
        }
        return;
    }

    if (data.type === 'setAudioOutputConfig') {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'audioOutputConfigError',
                displayId,
                message: '显示端不存在或已断开'
            }));
            return;
        }
        const deviceKey = normalizeAudioOutputDeviceKey(data.deviceKey);
        displayData.state.audioOutputDeviceKey = deviceKey;
        persistDisplayState(displayData, { audioOutputDeviceKey: deviceKey });
        const message = {
            type: 'audioOutputConfig',
            displayId,
            deviceKey
        };
        sendToDisplay(displayId, message);
        broadcastToControls({ type: 'displayAudioOutputConfigChanged', ...message });
        ws.send(JSON.stringify(message));
        broadcastDisplayList();
        log('播放', `显示端 ${displayId} 输出设备已更新: device=${deviceKey}`);
        return;
    }

    if (data.type === 'requestAudioOutputDevices') {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'audioOutputDevicesError',
                displayId,
                message: '显示端不存在或已断开'
            }));
            return;
        }
        if (!sendToDisplay(displayId, { type: 'requestAudioOutputDevices' })) {
            ws.send(JSON.stringify({
                type: 'audioOutputDevicesError',
                displayId,
                message: '显示端当前不可用'
            }));
        }
        return;
    }

    if (data.type === 'setVoiceRecordingMode') {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'displayRecordingModeError',
                displayId,
                message: '显示端不存在或已断开'
            }));
            return;
        }
        const mode = normalizeVoiceRecordingMode(data.mode);
        displayData.state.voiceRecordingMode = mode;
        persistDisplayState(displayData, { voiceRecordingMode: mode });
        sendToDisplay(displayId, { type: 'voiceRecordingConfig', mode });
        broadcastToControls({ type: 'displayRecordingModeChanged', displayId, mode });
        broadcastDisplayList();
        log('录音', `显示端 ${displayId} 录音模式已更新: ${mode}`);
        return;
    }

    if (['listDisplayCameras', 'requestDisplayCamera', 'stopDisplayCamera'].includes(data.type)) {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'displayCameraStatus',
                displayId,
                requestId: data.requestId || null,
                state: 'error',
                error: '显示端不存在或已断开'
            }));
            return;
        }
        const capabilities = displayData.state.capabilities || DEFAULT_CAPABILITIES;
        if (capabilities.cameraCapture !== true) {
            ws.send(JSON.stringify({
                type: 'displayCameraStatus',
                displayId,
                requestId: data.requestId || null,
                state: 'error',
                error: '显示端摄像头能力已关闭'
            }));
            return;
        }
        const requestId = typeof data.requestId === 'string' && data.requestId
            ? data.requestId
            : generateCorrelationId('display-camera');
        if (data.type === 'stopDisplayCamera') {
            const session = displayCameraSessions.get(requestId);
            if (!session || session.controlSocket !== ws || session.displayId !== displayId) {
                ws.send(JSON.stringify({ type: 'displayCameraStatus', displayId, requestId, state: 'error', error: '摄像头请求不存在或无权操作' }));
                return;
            }
            sendToDisplay(displayId, { type: 'stopDisplayCamera', requestId });
            return;
        }
        displayCameraSessions.set(requestId, {
            requestId,
            displayId,
            controlSocket: ws,
            mode: data.mode === 'realtime' ? 'realtime' : 'single'
        });
        const message = data.type === 'listDisplayCameras'
            ? { type: 'listDisplayCameras', requestId }
            : {
                type: 'requestDisplayCamera',
                requestId,
                mode: data.mode === 'realtime' ? 'realtime' : 'single',
                cameraId: typeof data.cameraId === 'string' ? data.cameraId : ''
            };
        if (!sendToDisplay(displayId, message)) {
            sendDisplayCameraToControl(displayCameraSessions.get(requestId), {
                type: 'displayCameraStatus',
                requestId,
                state: 'error',
                error: '显示端当前不可用'
            });
            closeDisplayCameraSession(requestId);
        }
        return;
    }

    if (data.type === 'requestDisplayRecording') {
        if (globalRecordingPaused) {
            ws.send(JSON.stringify({
                type: 'displayRecordingResult',
                displayId,
                requestId: data.requestId || null,
                mode: normalizeVoiceRecordingMode(data.mode),
                completed: false,
                error: '全局录音已暂停',
                discard: true
            }));
            return;
        }
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'displayRecordingResult',
                displayId,
                requestId: data.requestId || null,
                mode: normalizeVoiceRecordingMode(data.mode),
                completed: false,
                error: '显示端不存在或已断开'
            }));
            return;
        }
        const mode = normalizeVoiceRecordingMode(data.mode || displayData.state.voiceRecordingMode);
        if (mode === 'asr') {
            ws.send(JSON.stringify({
                type: 'displayRecordingResult',
                displayId,
                requestId: data.requestId || null,
                mode,
                completed: false,
                error: '普通 ASR 模式不支持控制端录音回放'
            }));
            return;
        }
        const capabilities = displayData.state.capabilities || DEFAULT_CAPABILITIES;
        if (capabilities.voiceRecording !== true) {
            ws.send(JSON.stringify({
                type: 'displayRecordingResult',
                displayId,
                requestId: data.requestId || null,
                mode,
                completed: false,
                error: '显示端录音能力已关闭'
            }));
            return;
        }
        const requestId = typeof data.requestId === 'string' && data.requestId
            ? data.requestId
            : generateCorrelationId('display-recording');
        if (displayRecordingSessions.has(requestId)) {
            ws.send(JSON.stringify({
                type: 'displayRecordingResult',
                displayId,
                requestId,
                mode,
                completed: false,
                error: '录音请求已存在'
            }));
            return;
        }
        if (mode !== displayData.state.voiceRecordingMode) {
            displayData.state.voiceRecordingMode = mode;
            persistDisplayState(displayData, { voiceRecordingMode: mode });
            sendToDisplay(displayId, { type: 'voiceRecordingConfig', mode });
            broadcastToControls({ type: 'displayRecordingModeChanged', displayId, mode });
            broadcastDisplayList();
        }
        const session = {
            requestId,
            displayId,
            mode,
            controlSocket: ws,
            nextSequence: 0,
            state: 'requested',
            lastSeenAt: Date.now(),
            timer: null
        };
        session.timer = setTimeout(() => {
            const active = displayRecordingSessions.get(requestId);
            if (!active) return;
            failDisplayRecordingSession(active, '录音达到最长 60 秒');
        }, DISPLAY_RECORDING_MAX_DURATION_MS + 1000);
        displayRecordingSessions.set(requestId, session);
        const sent = sendToDisplay(displayId, {
            type: 'displayRecordingRequest',
            action: 'start',
            requestId,
            mode,
            maxDurationMs: DISPLAY_RECORDING_MAX_DURATION_MS
        });
        if (!sent) {
            failDisplayRecordingSession(session, '显示端当前不可用', false);
            return;
        }
        return;
    }

    if (data.type === 'stopDisplayRecording') {
        const requestId = typeof data.requestId === 'string' ? data.requestId : '';
        const session = displayRecordingSessions.get(requestId);
        if (!session || session.controlSocket !== ws || (displayId && session.displayId !== displayId)) {
            ws.send(JSON.stringify({
                type: 'displayRecordingResult',
                displayId,
                requestId: requestId || null,
                completed: false,
                error: '录音请求不存在或无权操作'
            }));
            return;
        }
        session.state = 'stopping';
        sendDisplayRecordingToControl(session, {
            type: 'displayRecordingStatus',
            displayId: session.displayId,
            requestId,
            mode: session.mode,
            state: 'stopping'
        });
        if (!sendToDisplay(session.displayId, {
            type: 'displayRecordingRequest',
            action: 'stop',
            requestId,
            mode: session.mode,
            reason: 'control'
        })) {
            failDisplayRecordingSession(session, '显示端当前不可用', false);
        }
        return;
    }

    if (data.type === 'setVoiceVad') {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'voiceVadConfigError',
                displayId,
                message: '显示端不存在或已断开'
            }));
            return;
        }
        const threshold = normalizeVadThreshold(data.threshold);
        const silenceDurationMs = normalizeVadDuration(
            data.silenceDurationMs,
            displayData.state.vadSilenceDurationMs || DEFAULT_VAD_SILENCE_DURATION_MS
        );
        const minSpeechDurationMs = normalizeVadDuration(
            data.minSpeechDurationMs,
            displayData.state.vadMinSpeechDurationMs || DEFAULT_VAD_MIN_SPEECH_DURATION_MS
        );
        displayData.state.vadThreshold = threshold;
        displayData.state.vadSilenceDurationMs = silenceDurationMs;
        displayData.state.vadMinSpeechDurationMs = minSpeechDurationMs;
        persistDisplayState(displayData, {
            vadThreshold: threshold,
            vadSilenceDurationMs: silenceDurationMs,
            vadMinSpeechDurationMs: minSpeechDurationMs
        });
        const vadConfig = {
            type: 'voiceVadConfig',
            threshold,
            silenceDurationMs,
            minSpeechDurationMs
        };
        sendToDisplay(displayId, vadConfig);
        ws.send(JSON.stringify({ ...vadConfig, displayId }));
        broadcastDisplayList();
        log('语音', `控制端更新显示端 ${displayId} VAD 配置: threshold=${threshold}, silence=${silenceDurationMs}ms, minSpeech=${minSpeechDurationMs}ms`);
        return;
    }

    if (data.type === 'detectVoiceNoise') {
        if (!displayData) {
            ws.send(JSON.stringify({
                type: 'voiceVadNoiseResult',
                displayId,
                requestId: data.requestId || null,
                error: '显示端不存在或已断开'
            }));
            return;
        }
        const requestId = data.requestId || generateCorrelationId('vad-noise');
        const sent = sendToDisplay(displayId, {
            type: 'voiceVadNoiseTest',
            requestId,
            durationMs: 3000
        });
        if (!sent) {
            ws.send(JSON.stringify({
                type: 'voiceVadNoiseResult',
                displayId,
                requestId,
                error: '显示端当前不可用'
            }));
            return;
        }
        ws.send(JSON.stringify({ type: 'voiceVadNoiseStarted', displayId, requestId, durationMs: 3000 }));
        log('语音', `开始检测显示端 ${displayId} 底噪，requestId=${requestId}`);
        return;
    }

    if (data.type === 'getConversationConfirmationConfig') {
        ws.send(JSON.stringify({
            type: 'conversationConfirmationConfig',
            ...getConversationConfirmationConfig()
        }));
        return;
    }

    if (data.type === 'getVoiceConversationConfig') {
        ws.send(JSON.stringify({
            type: 'voiceConversationConfig',
            ...getVoiceConversationWindowConfig()
        }));
        return;
    }

    if (asrLongQueueSettings.handle(ws, data)) return;
    if (await gpuInferenceConfig.handle(data, ws)) return;
    if (await serverLlmConfig.handle(data, ws)) return;
    if (doubaoWebViewSettings.handle(ws, data)) return;
    if (remoteLoginSettings.handle(ws, data)) return;

    if (data.type === 'getTemporaryConversation') {
        ws.send(JSON.stringify({
            type: 'temporaryConversation',
            action: 'snapshot',
            conversation: getTemporaryConversationSnapshot()
        }));
        return;
    }

    if (data.type === 'clearTemporaryConversation') {
        try {
            clearTemporaryConversation(data);
        } catch (error) {
            ws.send(JSON.stringify({ type: 'temporaryConversationError', message: error.message }));
        }
        return;
    }

    if (data.type === 'startTemporaryConversation') {
        const role = resolveTemporaryConversationRole(data.roleName);
        if (!role) {
            ws.send(JSON.stringify({
                type: 'temporaryConversationError',
                message: '临时对话角色不存在或没有角色定义'
            }));
            return;
        }
        replaceTemporaryConversation(data.displayId || null, role.roleName);
        return;
    }

    if (data.type === 'setVoiceConversationConfig') {
        const normalized = setVoiceConversationWindowConfig(data, 'control');
        ws.send(JSON.stringify({
            type: 'voiceConversationConfig',
            ...normalized,
            source: 'control'
        }));
        return;
    }

    if (data.type === 'setConversationConfirmationConfig') {
        const mode = setConversationConfirmationMode(data.mode, 'control');
        ws.send(JSON.stringify({
            type: 'conversationConfirmationConfig',
            ...getConversationConfirmationConfig(),
            mode
        }));
        return;
    }
    
    if (data.type === 'voiceCommand') {
                    (async () => {
                        try {
                            const playOnControl = data.playOnControl || false;
                            const targetDisplayId = data.displayId || displayId;
                            const isDisplayVoiceInput = displayData?.ws === ws;
                            const isDisplayChatVoiceInput = isDisplayVoiceInput
                                && displayData?.state?.chatLayerVisible === true;
                            let voicePlaybackTargetId = null;
                            const rememberCurrentPlaybackTarget = ({ displayId: playbackDisplayId }) => {
                                voicePlaybackTargetId = playbackDisplayId;
                            };

                            if (isDisplayVoiceInput
                                && ['awaitingPassword', 'active'].includes(repairModeStates.get(targetDisplayId)?.state)) {
                                await handleRepairModeDisplayInput(targetDisplayId, data.text);
                                return;
                            }

                            if (isDisplayVoiceInput && pendingConversationConfirmations.has(targetDisplayId)) {
                                const handled = await handlePendingConversationConfirmation(targetDisplayId, data.text);
                                if (!handled) {
                                    log('语音', `显示端 ${targetDisplayId} 等待对话确认，忽略非确认输入: ${JSON.stringify(data.text)}`);
                                }
                                return;
                            }

                            if (isDisplayVoiceInput
                                && !isDisplayChatVoiceInput
                                && data.conversationActive === true
                                && conversationConfirmationMode !== 'off'
                                && !voiceCommand.isWakeFreeVoiceCommand(data.text)) {
                                requestConversationConfirmation(targetDisplayId, data.text, {
                                    temporaryConversation: data.temporaryConversation === true,
                                    temporaryConversationId: data.temporaryConversationId || null
                                });
                                return;
                            }
                            
                            const sendToControl = isDisplayVoiceInput
                                ? (msg) => broadcastToControls(msg)
                                : (msg) => ws.send(JSON.stringify(msg));
                            const sendVoiceChatUpdate = (msg) => {
                                sendToControl(msg);
                                if (isDisplayVoiceInput && targetDisplayId) {
                                    sendToDisplay(targetDisplayId, msg);
                                }
                            };
                            const voiceCommandTtsSession = { cancelled: false };
                            activeVoiceCommandTtsByClient.set(ws, voiceCommandTtsSession);
                            const playbackOptions = {
                                onPlaybackStarted: rememberCurrentPlaybackTarget,
                                shouldContinue: () => !voiceCommandTtsSession.cancelled
                                    && activeVoiceCommandTtsByClient.get(ws) === voiceCommandTtsSession
                            };
                            
                            const callbacks = playOnControl ? {
                                onResult: async (text) => {
                                    if (isRepairModeTtsSuppressed()) return;
                                    try {
                                        await sendControlVoiceTtsSentences(text, sendToControl, playbackOptions);
                                    } catch (err) {
                                        logError('VoiceCommand', `TTS生成失败: ${err.message}`);
                                    }
                                },
                                onError: async (text) => {
                                    if (isRepairModeTtsSuppressed()) return;
                                    try {
                                        await sendControlVoiceTtsSentences(text, sendToControl, playbackOptions);
                                    } catch (err) {
                                        logError('VoiceCommand', `TTS生成失败: ${err.message}`);
                                    }
                                }
                            } : {
                                onTts: isDisplayVoiceInput
                                    ? async (text) => sendVoiceInputTtsSentences(text, targetDisplayId, playbackOptions)
                                    : async (text) => sendVoiceCommandTtsSentences(text, targetDisplayId, playbackOptions),
                                onStop: async () => {
                                    voiceCommandTtsSession.cancelled = true;
                                    const stopTargetDisplayId = voicePlaybackTargetId
                                        || getVoicePlaybackStopTarget(targetDisplayId);
                                    if (stopTargetDisplayId) {
                                        sendToDisplay(stopTargetDisplayId, { type: 'tts', action: 'stop' });
                                    }
                                }
                            };
                            // 有语音播放能力的来源端已经收到天气 TTS；天气详情只给无声来源端做文字兜底。
                            callbacks.shouldSendDisplayAction = ({ action }) => (
                                action !== 'weatherResult' || !hasManualVoicePlayback(targetDisplayId)
                            );
                            
                            const result = await voiceCommand.processVoiceCommand(
                                data.text,
                                targetDisplayId,
                                callbacks,
                                false,
                                {
                                    groupAssistantNames: getDisplayVoiceAssistantNames(),
                                    conversationActive: data.conversationActive === true,
                                    oneShotGroup: data.oneShotGroup === true,
                                    temporaryConversation: data.temporaryConversation === true,
                                    temporaryConversationId: data.temporaryConversationId || null
                                }
                            );
                            
                            if (!result) return;

                            if (result.type === 'repairMode') {
                                if (!isDisplayVoiceInput) {
                                    const message = '修复模式只能从显示端语音进入';
                                    if (targetDisplayId) {
                                        sendToDisplay(targetDisplayId, {
                                            type: 'voiceCommand',
                                            action: 'response',
                                            text: message
                                        });
                                        void sendVoiceCommandTtsSentences(message, targetDisplayId);
                                    }
                                    return;
                                }
                                if (result.action === 'enter') {
                                    beginRepairMode(targetDisplayId);
                                } else if (repairModeStates.has(targetDisplayId)) {
                                    clearRepairMode(targetDisplayId, 'voiceExit');
                                    await sendRepairModeResponse(targetDisplayId, '已退出修复模式');
                                } else {
                                    await sendRepairModeResponse(targetDisplayId, '当前未进入修复模式');
                                }
                                return;
                            }

                            if (result.type === 'showHelp') {
                                // 控制端网页显示帮助列表；目标显示端先收到完整文本，立即打开帮助弹窗。
                                if (controlClients.has(ws)) {
                                    sendToControl({ type: 'showHelp' });
                                }
                                if (targetDisplayId && sendToDisplay) {
                                    const helpTTS = voiceCommand.getVoiceCommandHelpText(
                                        chat.getCommands(),
                                        result.topic
                                    );
                                    sendToDisplay(targetDisplayId, {
                                        type: 'voiceCommand',
                                        action: 'response',
                                        text: helpTTS
                                    });
                                    (async () => {
                                        try {
                                            if (isDisplayVoiceInput) {
                                                await sendVoiceInputTtsSentences(helpTTS, targetDisplayId);
                                            } else {
                                                await sendVoiceCommandTtsSentences(helpTTS, targetDisplayId);
                                            }
                                        } catch (err) {
                                            logError('VoiceCommand', `帮助TTS生成失败: ${err.message}`);
                                        }
                                    })();
                                }
                            } else if (result.type === 'conversationConfirmationMode') {
                                const mode = setConversationConfirmationMode(result.mode, isDisplayVoiceInput ? 'voice' : 'control');
                                const modeText = mode === 'manual'
                                    ? '已开启对话确认'
                                    : mode === 'auto'
                                        ? '已开启对话自动确认，七秒内可说取消'
                                        : '已关闭对话确认';
                                if (targetDisplayId && sendToDisplay) {
                                    sendToDisplay(targetDisplayId, {
                                        type: 'voiceCommand',
                                        action: 'response',
                                        text: modeText
                                    });
                                    void (isDisplayVoiceInput
                                        ? sendVoiceInputTtsSentences(modeText, targetDisplayId)
                                        : sendVoiceCommandTtsSentences(modeText, targetDisplayId));
                                }
                            } else if (result.type === 'commandMode') {
                                const modeText = result.enabled ? '已开启指令模式' : '已关闭指令模式';
                                // 更新会话状态
                                const s = chat.getSession();
                                s.commandMode = result.enabled;
                                chat.setSession(s);
                                // 持久化到配置
                                config.set('voiceCommand.commandMode', result.enabled);
                                // 广播到所有控制端
                                broadcastToControls({ type: 'commandMode', enabled: result.enabled });
                                // 显示端 TTS 播报
                                if (targetDisplayId && sendToDisplay) {
                                    (async () => {
                                        try {
                                            if (isDisplayVoiceInput) {
                                                await sendVoiceInputTtsSentences(modeText, targetDisplayId);
                                            } else {
                                                await sendVoiceCommandTtsSentences(modeText, targetDisplayId);
                                            }
                                            sendToDisplay(targetDisplayId, {
                                                type: 'voiceCommand',
                                                action: 'response',
                                                text: modeText
                                            });
                                        } catch (err) {
                                            logError('VoiceCommand', `指令模式TTS失败: ${err.message}`);
                                        }
                                    })();
                                }
                            } else if (result.type === 'commands') {
                                await voiceCommand.executeCommands(result.actions, targetDisplayId, {
                                    onChat: async (message, systemPrompt, skipHistory) => {
                                        await handleChatMessage({
                                            content: message,
                                            displayId: targetDisplayId,
                                            playOnControl: playOnControl,
                                            routeVoiceToPreferredDisplay: isDisplayVoiceInput,
                                            voiceOriginDisplayId: isDisplayVoiceInput ? targetDisplayId : null,
                                            systemPrompt: systemPrompt,
                                            skipHistory: skipHistory || false,
                                            temporaryConversation: data.temporaryConversation === true,
                                            temporaryConversationId: data.temporaryConversationId || null,
                                            sendToControl: sendVoiceChatUpdate
                                        });
                                    },
                                    onSearch: async (searchResult) => {
                                        await handleLlmSearchCommand({
                                            query: searchResult.query,
                                            targetDisplayId,
                                            playOnControl,
                                            isDisplayVoiceInput,
                                            sendToControl
                                        });
                                    },
                                    onShowHelp: () => {
                                        sendToControl({ type: 'showHelp' });
                                    },
                                    onModeChange: (mode, target) => {
                                        sendToControl({
                                            type: mode,
                                            target: target,
                                            source: isDisplayVoiceInput ? 'displayVoice' : 'controlVoice',
                                            displayId: isDisplayVoiceInput ? targetDisplayId : null
                                        });
                                    },
                                    onSystemMessage: (content) => {
                                        sendToControl({ type: 'systemMessage', content: content });
                                    }
                                });
                            } else if (result.type === 'search') {
                                await handleLlmSearchCommand({
                                    query: result.query,
                                    targetDisplayId,
                                    playOnControl,
                                    isDisplayVoiceInput,
                                    sendToControl
                                });
                            } else if (result.type === 'chat') {
                                await handleChatMessage({
                                    content: result.message,
                                    displayId: targetDisplayId,
                                    playOnControl: playOnControl,
                                    routeVoiceToPreferredDisplay: isDisplayVoiceInput,
                                    voiceOriginDisplayId: isDisplayVoiceInput ? targetDisplayId : null,
                                    mode: result.mode || 'group',
                                    target: result.target || null,
                                    sessionId: result.sessionId || 'default',
                                    templateTarget: result.templateTarget,
                                    systemPrompt: result.systemPrompt,
                                    skipHistory: result.skipHistory || false,
                                    temporaryConversation: data.temporaryConversation === true,
                                    temporaryConversationId: data.temporaryConversationId || null,
                                    sendToControl: sendVoiceChatUpdate
                                });
                            } else if (result.type === 'privateMode' || result.type === 'groupMode') {
                                sendToControl({
                                    type: result.type,
                                    target: result.target,
                                    source: isDisplayVoiceInput ? 'displayVoice' : 'controlVoice',
                                    displayId: isDisplayVoiceInput ? targetDisplayId : null
                                });
                            } else if (result.type === 'systemMessage') {
                                sendToControl({ type: 'systemMessage', content: result.content });
                            }
                        } catch (err) {
                            logError('VoiceCommand', `处理失败: ${err.message}`);
                        }
                    })();
                    return;
                } else if (data.type === 'confirmVoiceCommand') {
                    await voiceCommand.executeReminderConfirmation(data.confirmationId, data.confirmed);
                    return;
                } else if (data.type === 'getSearchHistory') {
                    ws.send(JSON.stringify({
                        type: 'searchHistory',
                        history: voiceCommand.getSearchHistory()
                    }));
                    return;
                } else if (data.type === 'clearSearchHistory') {
                    voiceCommand.clearSearchHistory();
                    ws.send(JSON.stringify({
                        type: 'searchHistory',
                        history: []
                    }));
                    return;
                } else if (data.type === 'deleteSearchHistory') {
                    voiceCommand.deleteSearchHistoryItem(data.id);
                    ws.send(JSON.stringify({
                        type: 'searchHistory',
                        history: voiceCommand.getSearchHistory()
                    }));
                    return;
                } else if (data.type === 'getCommandRouting') {
                    ws.send(JSON.stringify({ type: 'commandRouting', routing: voiceCommand.getCommandRouting() }));
                    return;
                } else if (data.type === 'updateCommandRouting') {
                    const changed = voiceCommand.setCommandRouting(data.routing);
                    if (changed) {
                        config.set('voiceCommand.routing', voiceCommand.getCommandRouting());
                        broadcastToControls({ type: 'commandRouting', routing: voiceCommand.getCommandRouting() });
                    }
                    ws.send(JSON.stringify({ type: 'commandRouting', routing: voiceCommand.getCommandRouting() }));
                    return;
                } else if (data.type === 'getAssistantConfig') {
                    ws.send(JSON.stringify({
                        type: 'assistantConfig',
                        config: voiceCommand.getAssistantConfig()
                    }));
                    return;
                } else if (data.type === 'setAssistantConfig') {
                    voiceCommand.setAssistantConfig(data.config);
                    ws.send(JSON.stringify({
                        type: 'assistantConfig',
                        config: voiceCommand.getAssistantConfig()
                    }));
                    return;
                } else if (data.type === 'getReminders') {
                    (async () => {
                        const reminders = reminder.getReminders();
                        const today = new Date();
                        const todayReminders = reminders.filter(r => {
                            const reminderTime = new Date(r.timestamp);
                            return reminderTime.toDateString() === today.toDateString();
                        });
                        
                        if (todayReminders.length > 0 && displayId) {
                            const text = todayReminders.map(r => `${r.time} ${r.content}`).join('，');
                            try {
                                await sendVoiceCommandTtsSentences(`今日提醒：${text}`, displayId);
                            } catch (err) {
                                logError('语音命令', `今日提醒语音生成失败: ${err.message}`);
                            }
                        } else if (displayId) {
                            try {
                                await sendVoiceCommandTtsSentences('今天没有提醒', displayId);
                            } catch (err) {
                                logError('语音命令', `今日提醒语音生成失败: ${err.message}`);
                            }
                        }
                    })();
                    return;
                } else if (data.type === 'chatHistory') {
                    try {
                        const isDisplayChatSource = data.source === 'displayChat';
                        const historyOptions = isDisplayChatSource
                            ? {
                                mode: data.mode || 'group',
                                target: ['private', 'role'].includes(data.mode) ? data.target : null,
                                sessionId: data.mode === 'private'
                                    ? (data.sessionId || 'default')
                                    : null,
                                preserveThink: data.source === 'displayChat'
                            }
                            : { preserveThink: false };
                        ws.send(JSON.stringify({
                            type: 'chatHistory',
                            ...(isDisplayChatSource && typeof data.requestId === 'string'
                                ? { requestId: data.requestId } : {}),
                            history: chat.getHistory(historyOptions)
                        }));
                    } catch (error) {
                        logError('Chat', `读取 WebSocket 聊天历史失败: ${error.message}`);
                        ws.send(JSON.stringify({ type: 'chatHistoryError', message: error.message,
                            ...(data.source === 'displayChat' && typeof data.requestId === 'string'
                                ? { requestId: data.requestId } : {}) }));
                    }
                    return;
                } else if (data.type === 'clearChatHistory') {
                    const isDisplayChatSource = data.source === 'displayChat';
                    const correlation = isDisplayChatSource && typeof data.requestId === 'string'
                        ? { requestId: data.requestId } : {};
                    try {
                        const scope = {
                            mode: data.mode,
                            target: data.target,
                            sessionId: data.sessionId
                        };
                        const remainingHistory = scope.mode === 'temporary'
                            ? clearTemporaryConversation({ ...data, ...scope }) : chatHistoryClear.clear({ ...data, ...scope });
                        // 显示端只接收被清空范围的快照，其他私聊历史不能阻止当前面板刷新。
                        const history = isDisplayChatSource
                            ? chat.getHistory({ ...scope, preserveThink: true }) : remainingHistory;
                        log('Chat', `清空聊天历史 source=websocket mode=${data.mode || '-'} target=${data.target || '-'} sessionId=${data.sessionId || '-'}`);
                        ws.send(JSON.stringify({ type: 'chatHistory', history, ...correlation,
                            ...(isDisplayChatSource ? { cleared: true } : {}) }));
                    } catch (error) {
                        logError('Chat', `拒绝 WebSocket 清空聊天历史: ${error.message}`);
                        ws.send(JSON.stringify({ type: 'chatHistoryError', message: error.message, ...correlation }));
                    }
                    return;
                } else if (data.type === 'getChatSession') {
                    ws.send(JSON.stringify({
                        type: 'chatSession',
                        session: chat.getSession()
                    }));
                    return;
                } else if (data.type === 'setChatSession') {
                    const previousSession = chat.getSession();
                    const session = chat.setSession(data.session, {
                        source: data.source || 'unknown',
                        displayId: data.displayId || null
                    });
                    const modeChanged = previousSession.mode !== session.mode
                        || previousSession.privateTarget !== session.privateTarget;
                    if (modeChanged) {
                        const conversationUpdates = buildManualChatVoiceConversationUpdates({
                            offlineMode: OFFLINE_NODE_MODE,
                            source: data.source,
                            chatSession: session,
                            displays: Array.from(displayClients, ([displayId, displayData]) => ({
                                displayId,
                                voiceRecordingEnabled: isDisplayVoiceListeningEnabled(displayData)
                            }))
                        });
                        for (const update of conversationUpdates) {
                            const displayData = displayClients.get(update.displayId);
                            if (!displayData || !isDisplayVoiceListeningEnabled(displayData)) continue;
                            displayData.state.voiceConversation = update.conversation;
                            clearPendingConversationConfirmation(update.displayId, 'manualChatModeChanged');
                            armDisplayConversationTimer(update.displayId);
                        }
                    }
                    broadcastToControls({
                        type: 'chatSession',
                        session
                    });
                    if (data.source === 'displayChat') {
                        ws.send(JSON.stringify({
                            type: 'chatSession',
                            session
                        }));
                    }
                    return;
                } else if (data.type === 'listPrivateSessions') {
                    ws.send(JSON.stringify({
                        type: 'privateSessions',
                        target: data.target,
                        sessions: chat.listSessions(data.target)
                    }));
                    return;
                } else if (data.type === 'createPrivateSession') {
                    const session = chat.createSession(data.target, data.name);
                    ws.send(JSON.stringify({
                        type: 'privateSessionCreated',
                        target: data.target,
                        session: session
                    }));
                    broadcastToControls({
                        type: 'privateSessionCreated',
                        target: data.target,
                        session: session
                    });
                    return;
                } else if (data.type === 'deletePrivateSession') {
                    const success = chat.deleteSession(data.target, data.sessionId);
                    ws.send(JSON.stringify({
                        type: 'privateSessionDeleted',
                        target: data.target,
                        sessionId: data.sessionId,
                        success: success
                    }));
                    if (success) {
                        broadcastToControls({
                            type: 'privateSessionDeleted',
                            target: data.target,
                            sessionId: data.sessionId
                        });
                    }
                    return;
                } else if (data.type === 'switchPrivateSession') {
                    const success = chat.switchSession(data.target, data.sessionId);
                    if (success) {
                        ws.send(JSON.stringify({
                            type: 'privateSessionSwitched',
                            target: data.target,
                            sessionId: data.sessionId
                        }));
                        broadcastToControls({
                            type: 'privateSessionSwitched',
                            target: data.target,
                            sessionId: data.sessionId
                        });
                    }
                    return;
                } else if (data.type === 'getChatCommands') {
                    ws.send(JSON.stringify({
                        type: 'chatCommands',
                        commands: chat.getCommands()
                    }));
                    return;
                } else if (data.type === 'getBuiltinVoiceCommands') {
                    ws.send(JSON.stringify({
                        type: 'builtinVoiceCommands',
                        commands: voiceCommand.getBuiltinVoiceCommands()
                    }));
                    return;
                } else if (data.type === 'setChatCommands') {
                    chat.setCommands(data.commands);
                    broadcastToControls({
                        type: 'chatCommands',
                        commands: chat.getCommands()
                    });
                    return;
                } else if (data.type === 'mute') {
                    const result = muteAllDisplays();
                    ws.send(JSON.stringify({
                        type: 'muteResult',
                        success: result,
                        message: result ? '已静音所有显示端' : '已经是静音状态',
                        isMuted: muteState.isMuted
                    }));
                    return;
                } else if (data.type === 'unmute') {
                    const result = unmuteAllDisplays();
                    ws.send(JSON.stringify({
                        type: 'muteResult',
                        success: result,
                        message: result ? '已取消静音' : '当前不是静音状态',
                        isMuted: muteState.isMuted
                    }));
                    return;
                } else if (data.type === 'todayReminders') {
                    (async () => {
                        try {
                            await voiceCommand.handleTodayReminders(data.displayId || displayId);
                        } catch (err) {
                            logError('今日提醒', `处理失败: ${err.message}`);
                        }
                    })();
                    return;
                } else if (data.type === 'tomorrowReminders') {
                    (async () => {
                        try {
                            await voiceCommand.handleTomorrowReminders(data.displayId || displayId);
                        } catch (err) {
                            logError('明日提醒', `处理失败: ${err.message}`);
                        }
                    })();
                    return;
                } else if (data.type === 'mediaBatch') {
                    log('系统', `收到 mediaBatch, displayIds: ${data.displayIds}`);
                    const media = normalizeMediaBatchPayload(data.media);
                    if (!media) {
                        logError('媒体', '拒绝下发无效媒体：直连地址和代理地址均为空');
                        ws.send(JSON.stringify({ type: 'mediaError', message: '媒体地址不可用，无法播放' }));
                        return;
                    }
                    const displayIds = data.displayIds || [];
                    displayIds.forEach(id => {
                        const dd = displayClients.get(id);
                        if (dd) {
                            const mediaForDisplay = applyTextMediaRoute(media, id, displayIds);
                            if (mediaForDisplay?.mediaType === 'text') {
                                textMediaTtsService.setDisplayRoute(id, mediaForDisplay.route);
                            } else {
                                textMediaTtsService.clearDisplayRoute(id);
                            }
                            if (dd.state.currentPlaylist) {
                                dd.state.currentPlaylist = null;
                                persistDisplayState(dd, { currentPlaylist: null });
                            }
                            if (mediaForDisplay.temp) {
                                // 记录临时媒体信息：控制端刷新后用于裁剪预览区占位提示
                                dd.state.lastTempMedia = {
                                    fileName: mediaForDisplay.fileName,
                                    mediaType: mediaForDisplay.mediaType,
                                    width: mediaForDisplay.width,
                                    height: mediaForDisplay.height
                                };
                                // 临时媒体也更新当前媒体（仅内存不持久化），
                                // 避免 displayState 恢复旧媒体顶掉刷新后的占位提示
                                dd.state.currentMedia = mediaForDisplay;
                                dd.state.currentMediaProgress = null;
                            } else {
                                dd.state.lastTempMedia = null;
                                dd.state.currentMedia = mediaForDisplay;
                                dd.state.currentMediaProgress = null;
                                persistDisplayState(dd, {
                                    currentMedia: mediaForDisplay,
                                    currentMediaProgress: null
                                });
                            }
                            log('系统', `${mediaForDisplay.temp ? '临时媒体' : '媒体'}发送到显示端: ${id}`);
                            sendToDisplay(id, mediaForDisplay);
                        }
                    });
                    return;
                } else if (data.type === 'playlistRequest' || data.type === 'playlistUrlRequest') {
                    (async () => {
                        try {
                            const displayIds = data.displayIds || [];
                            if (displayIds.length === 0) {
                                ws.send(JSON.stringify({ type: 'playlistError', message: '没有可用的显示端' }));
                                return;
                            }
                            let playlist;
                            let dynamicCursor = null;
                            const urlList = data.type === 'playlistUrlRequest';
                            const dynamic = !urlList && !data.temp && data.libraryType === 'quark';
                            if (urlList) {
                                if (data.temp) throw new Error('URL 列表不能与临时文件模式混用');
                                playlist = playlistManager.buildFromUrls(data.urls);
                            } else if (dynamic) {
                                const cursor = playlistManager.createDirectoryCursor(data.libraryId, data.path, data);
                                const batch = await nextDynamicPlaylistBatch(cursor, data.remoteNodeId);
                                playlist = batch.playlist;
                                dynamicCursor = batch.cursor;
                            } else if (data.libraryType === 'bilibili' && !data.temp) {
                                playlist = await bilibiliListService.buildPlaylist({
                                    folderId: data.folderId, collectionUrl: data.collectionUrl, mode: data.mode, sortBy: data.sortBy, direction: data.direction,
                                    // 控制端弹幕开关开启时才下发弹幕地址。
                                    danmaku: data.danmaku === true,
                                    origin: `${useHttps ? 'https' : 'http'}://${getLocalIP()}:${PORT}`
                                });
                                for (const item of playlist) {
                                    const path = new URL(item.url);
                                    const bvid = path.pathname.split('/').at(-1);
                                    const parsed = parseBilibiliVideoUrl(`https://www.bilibili.com/video/${bvid}?p=${path.searchParams.get('p')}`);
                                    if (await bilibiliDownloads.lookup(parsed)) {
                                        item.url = `${useHttps ? 'https' : 'http'}://${getLocalIP()}:${PORT}/api/bilibili/local/${parsed.bvid}?p=${parsed.page}`;
                                        delete item.bilibiliDash;
                                        delete item.bilibiliMp4;
                                    }
                                }
                            } else if (data.temp) {
                                playlist = playlistManager.buildFromTemp(data.files || [], {
                                    mode: data.mode, sortBy: data.sortBy, direction: data.direction, mediaTypes: data.mediaTypes
                                });
                            } else if (data.remoteNodeId) {
                                const remoteNode = aascServerRegistry.get(data.remoteNodeId);
                                const remoteResult = await requestRemoteMediaLibrary({
                                    registry: aascServerRegistry,
                                    nodeId: data.remoteNodeId,
                                    command: 'media.library.playlist',
                                    payload: {
                                        id: data.libraryId,
                                        path: data.path || '/',
                                        recursive: data.recursive,
                                        mode: data.mode,
                                        sortBy: data.sortBy,
                                        direction: data.direction,
                                        mediaTypes: data.mediaTypes
                                    }
                                });
                                playlist = normalizeRemotePlaylist(
                                    remoteResult?.playlist || [],
                                    data.remoteNodeId,
                                    remoteNode?.url,
                                    data.libraryId
                                );
                            } else {
                                playlist = await playlistManager.buildFromLibrary(data.libraryId, data.path, {
                                    recursive: data.recursive, mode: data.mode, sortBy: data.sortBy, direction: data.direction, mediaTypes: data.mediaTypes
                                });
                            }
                            if (!playlist || playlist.length === 0) {
                                ws.send(JSON.stringify({ type: 'playlistError', message: '没有可播放的媒体文件' }));
                                return;
                            }
                            const listId = 'pl-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
                            const voiceRouteByDisplayId = buildTextPlaylistVoiceRoutes(displayIds);
                            const startData = {
                                listId, playlist,
                                interval: data.interval || 0,
                                loop: dynamic ? false : !!data.loop,
                                ...(dynamic ? { dynamicCursor, dynamicBatch: 0, dynamicRemoteNodeId: data.remoteNodeId || null } : {}),
                                announceName: !!data.announceName,
                                selectedDisplayIds: voiceRouteByDisplayId.selectedDisplayIds,
                                selectedVoiceDisplayIds: voiceRouteByDisplayId.selectedVoiceDisplayIds,
                                voiceRouteByDisplayId: voiceRouteByDisplayId.voiceRouteByDisplayId
                            };
                            const buildStartDataForDisplay = (id, playlistForDisplay) => {
                                const route = voiceRouteByDisplayId.voiceRouteByDisplayId[id] || buildTextVoiceRoute(id, displayIds);
                                return {
                                    ...startData,
                                    playlist: playlistForDisplay || playlist,
                                    selectedDisplayIds: route.selectedDisplayIds,
                                    selectedVoiceDisplayIds: route.selectedVoiceDisplayIds,
                                    voiceTargetDisplayId: route.voiceTargetDisplayId,
                                    voiceRouteByDisplayId: voiceRouteByDisplayId.voiceRouteByDisplayId
                                };
                            };
                            const tempPlaylistMetadata = data.temp ? playlist.map(item => ({
                                fileName: item.fileName,
                                mediaType: item.mediaType,
                                mimeType: item.mimeType,
                                format: item.format,
                                width: item.width,
                                height: item.height,
                                tempPreviewKey: item.tempPreviewKey
                            })) : null;
                            const sentIds = [];
                            displayIds.forEach(id => {
                                const dd = displayClients.get(id);
                                if (!dd) return;
                                const statePlaylist = data.temp ? tempPlaylistMetadata.map(item => ({
                                    fileName: item.fileName,
                                    mediaType: item.mediaType,
                                    mimeType: item.mimeType,
                                    format: item.format,
                                    width: item.width,
                                    height: item.height,
                                    tempPreviewKey: item.tempPreviewKey
                                })) : playlist;
                                const stateStartData = {
                                    ...buildStartDataForDisplay(id, statePlaylist),
                                    temp: !!data.temp
                                };
                                textMediaTtsService.setDisplayRoute(id, {
                                    selectedDisplayIds: stateStartData.selectedDisplayIds,
                                    selectedVoiceDisplayIds: stateStartData.selectedVoiceDisplayIds,
                                    voiceTargetDisplayId: stateStartData.voiceTargetDisplayId
                                });
                                // 控制端刷新只需要恢复当前项文件名和预览元数据；临时列表不把 base64 放入状态，
                                // 避免 getState/配置同步携带整批音频内容；语音路由字段仍需保留以支持重连恢复。
                                const currentPlaylist = {
                                    startData: stateStartData,
                                    index: 0,
                                    state: 'playing',
                                    currentTime: 0,
                                    duration: 0,
                                    currentTextPage: 0,
                                    currentTextPageTotal: 0,
                                    currentTextSentence: 0,
                                    currentTextSentenceTotal: 0,
                                    currentTextFormat: null,
                                    temp: !!data.temp
                                };
                                // 批量临时播放开始，清除单文件临时媒体记录（避免陈旧占位）
                                if (data.temp) {
                                    dd.state.lastTempMedia = null;
                                    if (dd.state.currentPlaylist) {
                                        dd.state.currentPlaylist = null;
                                        persistDisplayState(dd, { currentPlaylist: null });
                                    }
                                    dd.state.currentPlaylist = { ...currentPlaylist };
                                    dd.state.currentMediaProgress = null;
                                } else {
                                    dd.state.currentPlaylist = { ...currentPlaylist };
                                    dd.state.currentMediaProgress = null;
                                    persistDisplayState(dd, {
                                        currentPlaylist: dd.state.currentPlaylist,
                                        currentMediaProgress: null
                                    });
                                }
                                sendToDisplay(id, {
                                    type: 'playlistStart',
                                    ...buildStartDataForDisplay(id, playlist),
                                    temp: !!data.temp
                                });
                                sentIds.push(id);
                            });
                            ws.send(JSON.stringify({
                                type: 'playlistStarted',
                                listId,
                                total: playlist.length,
                                displayIds: sentIds,
                                temp: !!data.temp,
                                ...(tempPlaylistMetadata ? { playlist: tempPlaylistMetadata } : {})
                            }));
                        } catch (err) {
                            logError('批量播放', `生成列表失败: ${err.message}`);
                            ws.send(JSON.stringify({ type: 'playlistError', message: '生成播放列表失败: ' + err.message }));
                        }
                    })();
                    return;
                } else if (data.type === 'playlistControl') {
                    (data.displayIds || []).forEach(id => {
                        const dd = displayClients.get(id);
                        if (!dd) return;
                        sendToDisplay(id, { type: 'playlistControl', action: data.action, index: data.index });
                        if (['pause', 'prev', 'next', 'jump'].includes(data.action)) {
                            // 批量控制不会携带文本 playbackId；按源显示端当前上下文取消，保留 route 供恢复后新句使用。
                            textMediaTtsService.cancel(id);
                        }
                        if (data.action === 'stop' && dd.state.currentPlaylist) {
                            textMediaTtsService.clearDisplayRoute(id);
                            dd.state.currentPlaylist = null;
                            persistDisplayState(dd, { currentPlaylist: null });
                        }
                    });
                    return;
                }

                // 手动语音可只在控制端播放或指定displayIds，不要求存在单一主显示端。
                const isManualTtsPlay = data.type === 'tts' && data.action === 'play' && data.text;
                if (!displayData && !isManualTtsPlay) return;

                if (data.type === 'getState') {
                    const stateToSend = { ...displayData.state };
                    if (stateToSend.currentMedia) {
                        stateToSend.currentMediaUrl = stateToSend.currentMedia.url;
                        stateToSend.currentMediaType = stateToSend.currentMedia.mediaType;
                    }
                    ws.send(JSON.stringify({
                        type: 'displayState',
                        displayId: displayId,
                        state: stateToSend
                    }));
                } else if (data.type === 'media') {
                    if (displayData.state.currentPlaylist) {
                        displayData.state.currentPlaylist = null;
                        persistDisplayState(displayData, { currentPlaylist: null });
                    }
                    if (data.media.temp) {
                        // 记录临时媒体信息：控制端刷新后用于裁剪预览区占位提示
                        displayData.state.lastTempMedia = {
                            fileName: data.media.fileName,
                            mediaType: data.media.mediaType,
                            width: data.media.width,
                            height: data.media.height
                        };
                        // 临时媒体也持久化为当前媒体：
                        // 显示端 reload 后 restoreState 恢复最近发的临时网页/媒体，不回退到旧的正式媒体
                        displayData.state.currentMedia = data.media;
                        displayData.state.currentMediaProgress = null;
                        persistDisplayState(displayData, {
                            currentMedia: data.media,
                            currentMediaProgress: null
                        });
                    } else {
                        displayData.state.lastTempMedia = null;
                        displayData.state.currentMedia = data.media;
                        displayData.state.currentMediaProgress = null;
                        persistDisplayState(displayData, {
                            currentMedia: data.media,
                            currentMediaProgress: null
                        });
                    }
                    sendToDisplay(displayId, data.media);
                } else if (data.type === 'control') {
                    if (data.action === 'backgroundMedia') {
                        const backgroundMedia = updateBackgroundMedia(displayData.state.backgroundMedia, data.value);
                        if (!backgroundMedia) {
                            ws.send(JSON.stringify({ type: 'backgroundMediaError', displayId, message: '背景媒体地址或参数无效' }));
                            return;
                        }
                        displayData.state.backgroundMedia = backgroundMedia;
                        displayData.state.backgroundMediaStatus = null;
                        persistDisplayState(displayData, { backgroundMedia });
                        sendToDisplay(displayId, { type: 'control', action: 'backgroundMedia', value: backgroundMedia });
                        broadcastToControls({ type: 'backgroundMediaChanged', displayId, backgroundMedia });
                        return;
                    }
                    if (mediaLoopService.handle(displayData, data)) return;
                    if (videoBlackBordersControl.handle(displayData, data)) return;
                    if (data.action === 'mmdVisibility') {
                        const result = updateDisplayMmdVisibility(displayData, data.value);
                        if (!result.ok) sendMmdVisibilityError(ws, displayId, result.message);
                        return;
                    }
                    if (handleTextMediaControlMessage({
                        displayId,
                        data,
                        displayData,
                        persistDisplayState,
                        sendToDisplay,
                        textMediaTtsService
                    })) return;
                    if (data.action === 'rotate') {
                        displayData.state.rotation = data.value;
                        persistDisplayState(displayData, { rotation: data.value });
                    } else if (data.action === 'fit') {
                        displayData.state.fit = data.value;
                        persistDisplayState(displayData, { fit: data.value });
                    } else if (data.action === 'dynamicFitConfig') {
                        const dynamicFitConfig = normalizeDynamicFitConfig(data.value);
                        displayData.state.dynamicFitConfig = dynamicFitConfig;
                        persistDisplayState(displayData, { dynamicFitConfig });
                        data.value = dynamicFitConfig;
                    } else if (data.action === 'crop') {
                        displayData.state.crop = data.value;
                        persistDisplayState(displayData, { crop: data.value });
                    } else if (data.action === 'volume') {
                        displayData.state.volume = data.value;
                        persistDisplayState(displayData, { volume: data.value });
                    } else if (data.action === 'play') {
                        displayData.state.isPlaying = data.value;
                        persistDisplayState(displayData, { isPlaying: data.value });
                    } else if (data.action === 'htmlScroll') {
                        // html 滚动模式持久化：显示端重启/刷新后恢复
                        displayData.state.currentHtmlScroll = data.value;
                        persistDisplayState(displayData, { currentHtmlScroll: data.value });
                    } else if (data.action === 'cropDebug') {
                        _cropDebugLog = !!data.value;
                    } else if (data.action === 'controlMode' || data.action === 'controlInput') {
                        // 控制模式开关与输入转发：不更新 state，原样转发显示端
                    } else if (data.action === 'sleepSettings') {
                        // 睡眠设置持久化：显示端刷新/重启后 restoreState 恢复
                        displayData.state.sleep = data.value;
                        persistDisplayState(displayData, { sleep: data.value });
                    }
                    sendToDisplay(displayId, data);
                } else if (data.type === 'tts') {
                    if (data.action === 'stop') {
                        if (data.chatOnly && data.chatTtsConversationId) {
                            stopChatTtsPlayback({
                                conversationId: data.chatTtsConversationId,
                                phase: data.chatTtsPhase || null,
                                displayId,
                                displayIds: data.displayIds || [],
                                playOnControl: data.playOnControl === true,
                                ws
                            });
                        } else {
                            manualChatTts.stopTargets();
                            sendToDisplaysWithCapability('voicePlayback', data);
                        }
                    } else if (data.action === 'play' && data.text) {
                        void playManualChatTts(data, ws, { displayId });
                    } else if (data.action === 'setAutoTts') {
                        // 自动播报开关：既控制整点报时（time.announce 任务），也控制显示端媒体文件名播报。
                        // 持久化到 displayData.state.autoTts（显示端刷新/重启后 restoreState 恢复）+ 转发显示端
                        if (taskManager) {
                            (async () => {
                                try {
                                    const tasks = await taskManager.listTasks();
                                    const announce = tasks.find(t => t.taskName === 'time.announce');
                                    if (announce && announce.instances && announce.instances.length > 0) {
                                        const inst = announce.instances[0];
                                        await taskManager.handleWidgetAction(inst.instanceId, 'updateConfig', { enabled: data.enabled === true });
                                        log('报时', '自动播报: ' + (data.enabled ? '开启' : '关闭'));
                                    }
                                } catch (err) {
                                    logError('TTS', 'setAutoTts 失败: ' + err.message);
                                }
                            })();
                        }
                        if (displayData) {
                            const enabled = data.enabled === true;
                            displayData.state.autoTts = enabled;
                            persistDisplayState(displayData, { autoTts: enabled });
                        }
                        sendToDisplay(displayId, data);
                    } else {
                        sendToDisplay(displayId, data);
                    }
                } else if (data.type === 'chat') {
                    (async () => {
                        try {
                            const legacyTtsOptions = ttsProviderService.snapshot({ businessType: BUSINESS_TYPES.AI_REPLY,
                                templateTts: chat.getTemplateByName(data.useTemplate)?.tts, userText: data.message });
                            const ttsScheduler = createTtsGenerationScheduler(displayId, legacyTtsOptions);
                            const active = chat.getProfiles().find(profile => profile.name === chat.getActiveProfile());
                            const tierOverride = active?.mode === 'agent' ? null : await chatModelTierService.resolveForChat();
                            await chat.chatStream(data.message, {
                                tierOverride,
                                useTemplate: data.useTemplate,
                                displayId: displayId
                            }, {
                                onChunk: (chunk, fullMessage, reasoning) => {
                                    ws.send(JSON.stringify({
                                        type: 'chatChunk',
                                        chunk: chunk,
                                        message: fullMessage,
                                        reasoning
                                    }));
                                },
                                onSentence: (sentence, _message, _reasoning, _speech, _phase, subtitle) => {
                                    if (isPunctuationOnly(sentence)) return;
                                    ttsScheduler.enqueue(async () => {
                                        return generateChatTtsActions({ sentence, subtitle, stripMarkdown,
                                            conversationId: data.requestId || '', send: message => sendToDisplay(displayId, message),
                                            generate: cleanText => generateTtsWithFallback(cleanText, undefined, undefined, displayId, legacyTtsOptions) });
                                    }).then((result) => {
                                        if (!result) return;
                                        const { audioPath, sentence } = result;
                                        const fileName = path.basename(audioPath);
                                        sendToDisplay(displayId, {
                                            type: 'tts',
                                            action: 'playAudio',
                                            audioUrl: `/uploads/tts/${fileName}`,
                                            text: sentence,
                                            ...(result.ttsAction ? { ttsAction: result.ttsAction } : {}),
                                            ...(result.subtitle ? { subtitle: result.subtitle, speech: result.speech } : {})
                                        });
                                    }).catch(err => {
                                        logError('Chat', `TTS生成失败: ${err.message}`);
                                    });
                                },
                                onComplete: (fullMessage, history, reasoning, speech) => {
                                    ws.send(JSON.stringify({
                                        type: 'chatResponse',
                                        success: true,
                                        message: fullMessage,
                                        reasoning,
                                        speech,
                                        history: history
                                    }));
                                },
                                onError: (error) => {
                                    ws.send(JSON.stringify({
                                        type: 'chatResponse',
                                        success: false,
                                        error: error
                                    }));
                                }
                            });
                            await ttsScheduler.waitForIdle();
                        } catch (err) {
                            logError('Chat', `处理失败: ${err.message}`);
                            ws.send(JSON.stringify({
                                type: 'chatResponse',
                                requestId: data.requestId,
                                success: false,
                                error: err.message
                            }));
                        }
                    })();
                } else if (data.type === 'roleList') {
                    try {
                        ws.send(JSON.stringify({ type: 'roleList', roles: aiRoles.list() }));
                    } catch (err) {
                        ws.send(JSON.stringify({ type: 'roleError', message: err.message }));
                    }
                } else if (data.type === 'roleAdd') {
                    // 重名/空名/非法名由 role-store 抛错，捕获后回 roleError，避免进程崩溃
                    try {
                        aiRoles.add(data.name);
                        broadcastToControls({ type: 'roleList', roles: aiRoles.list() });
                    } catch (err) {
                        ws.send(JSON.stringify({ type: 'roleError', message: err.message }));
                    }
                } else if (data.type === 'roleDelete') {
                    try {
                        if (!aiRoles.list().some(r => r.name === data.role)) {
                            ws.send(JSON.stringify({ type: 'roleError', message: '角色不存在' }));
                            return;
                        }
                        await aiRoles.remove(data.role);
                        broadcastToControls({ type: 'roleList', roles: aiRoles.list() });
                    } catch (err) {
                        ws.send(JSON.stringify({ type: 'roleError', message: err.message }));
                    }
                } else if (data.type === 'roleHistory') {
                    try {
                        if (!aiRoles.list().some(r => r.name === data.role)) {
                            ws.send(JSON.stringify({ type: 'roleError', message: '角色不存在' }));
                            return;
                        }
                        ws.send(JSON.stringify({ type: 'roleHistory', role: data.role, history: aiRoles.history(data.role),
                            ...(data.source === 'displayChat' && typeof data.requestId === 'string'
                                ? { requestId: data.requestId } : {}) }));
                    } catch (err) {
                        ws.send(JSON.stringify({ type: 'roleError', message: err.message }));
                    }
                } else if (data.type === 'chatMessage') {
                    await handleChatMessageRequest(data, { displayId, ws });
                } else if (data.type === 'executeCommands') {
                    (async () => {
                        try {
                            await voiceCommand.executeCommands(data.actions, data.displayId, {
                                onChat: async (message, systemPrompt, skipHistory) => {
                                    await handleChatMessage({
                                        content: message,
                                        displayId: data.displayId,
                                        playOnControl: data.playOnControl,
                                        systemPrompt: systemPrompt,
                                        skipHistory: skipHistory || false,
                                        sendToControl: (msg) => {
                                            ws.send(JSON.stringify(msg));
                                        }
                                    });
                                },
                                onShowHelp: () => {
                                    ws.send(JSON.stringify({ type: 'showHelp' }));
                                },
                                onModeChange: (mode, target) => {
                                    ws.send(JSON.stringify({ type: mode, target: target }));
                                },
                                onSystemMessage: (content) => {
                                    ws.send(JSON.stringify({ type: 'systemMessage', content: content }));
                                }
                            });
                        } catch (err) {
                            logError('Commands', `执行失败: ${err.message}`);
                        }
                    })();
                }

}

function getLocalIP() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.address.startsWith('10.')) {
                continue;
            }
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return '127.0.0.1';
}

async function handleChatMessage(options) {
    const {
        requestId,
        content,
        images: rawImages = [],
        attachments: attachmentIds = [],
        displayContent,
        displayId,
        voiceOriginDisplayId = null,
        displayIds = [],
        playOnControl = false,
        routeVoiceToPreferredDisplay = false,
        systemPrompt: customSystemPrompt,
        templateTarget,
        mode = 'group',
        target,
        sessionId,
        skipHistory = false,
        allowRepairModeTts = false,
        chatTtsConversationId = null,
        chatTtsToken = null,
        temporaryConversation: temporaryConversationRequested = false,
        temporaryConversationId = null,
        internalGameUpdate = false,
        sendToControl
    } = options;
    const images = normalizeChatImages(rawImages);
    
    const effectiveRequestId = requestId || generateCorrelationId('chat');
    let tierOverride = null;
    let inputAttachments = [];
    try {
        const active = chat.getProfiles().find(profile => profile.name === chat.getActiveProfile());
        inputAttachments = await chatAttachments.resolve(attachmentIds, active || {});
        if (images.length + inputAttachments.length > 4) throw new Error('每条消息最多4个附件');
        if (inputAttachments.length && active?.mode === 'agent') throw new Error('当前Agent入口尚不支持附件，请切换普通LLM聊天');
        if (images.length && active?.supportsImageUpload === false) throw new Error('当前 LLM 配置不支持上传图片，请移除图片或切换配置');
        if (active?.mode !== 'agent') tierOverride = await chatModelTierService.resolveForChat();
    } catch (error) {
        sendToControl?.({ type: 'chatResponse', requestId: effectiveRequestId,
            success: false, error: error.message });
        return;
    }
    if (temporaryConversationRequested === true
        && temporaryConversationId
        && temporaryConversation.id
        && temporaryConversationId !== temporaryConversation.id) {
        sendToControl?.({
            type: 'chatResponse',
            requestId: effectiveRequestId,
            success: false,
            error: '临时会话已被替换，请刷新当前临时页签'
        });
        return;
    }
    const effectiveTemporaryConversationId = temporaryConversationRequested === true
        ? ensureTemporaryConversation(displayId || voiceOriginDisplayId || null)
        : null;
    const isTemporaryConversation = temporaryConversationRequested === true
        && effectiveTemporaryConversationId === temporaryConversation.id;
    const messageMode = isTemporaryConversation ? 'temporary' : mode;
    const messageTarget = messageMode === 'private' ? target : null;
    const effectiveTemplateTarget = ['group', 'temporary'].includes(messageMode) ? null : templateTarget;
    // 在消息开始时捕获模板声音，避免生成期间临时角色切换影响同一回复。
    const replyTemplateTts = chat.getTemplateByName(isTemporaryConversation ? temporaryConversation.roleName : effectiveTemplateTarget)?.tts;
    const effectiveSessionId = isTemporaryConversation ? effectiveTemporaryConversationId : sessionId;
    
    const savedInputImages = await Promise.all(images.map(image => chatImageAssets.save(image)));
    const userMessageRecord = chat.addMessage({
        role: 'control',
        name: '控制端',
        content: internalGameUpdate ? (displayContent || '棋盘落子') : (displayContent || content),
        images: [...savedInputImages, ...inputAttachments.filter(file => file.kind === 'image')],
        videos: inputAttachments.filter(file => file.kind === 'video'),
        attachments: inputAttachments,
        mode: messageMode,
        target: messageTarget,
        sessionId: effectiveSessionId,
        templateId: effectiveTemplateTarget || 'default'
    });
    await chatAttachments.bind(inputAttachments);
    if (isTemporaryConversation) {
        appendTemporaryConversationMessage(userMessageRecord, effectiveTemporaryConversationId);
    }
    
    const { systemPrompt, includeHistory, contextCount } = resolveChatContextOptions(chat, {
        mode: messageMode, templateTarget: effectiveTemplateTarget,
        temporaryRoleName: temporaryConversation.roleName,
        systemPrompt: customSystemPrompt, skipHistory
    });

    const preferredDisplayId = displayIds[0]
        || (routeVoiceToPreferredDisplay ? voiceOriginDisplayId || displayId : displayId)
        || null;
    const ttsConversationId = chatTtsConversationId || buildChatTtsConversationId({
        mode: messageMode,
        target: messageTarget,
        sessionId: effectiveSessionId,
        role: effectiveTemplateTarget
    });
    if (!chatTtsToken) {
        stopChatTtsPlayback({
            conversationId: ttsConversationId,
            displayId,
            displayIds,
            playOnControl,
            sendToControl
        });
    }
    const ttsToken = chatTtsToken || beginChatTtsGeneration(ttsConversationId);
    const replyTtsOptions = ttsProviderService.snapshot({ businessType: BUSINESS_TYPES.AI_REPLY,
        templateTts: replyTemplateTts, userText: displayContent || content });
    const ttsScheduler = tts ? createTtsGenerationScheduler(preferredDisplayId, replyTtsOptions) : null;
    const pendingTtsDeliveryPromises = [];
    const sendChatResponse = (payload) => {
        const responseLength = typeof payload.message === 'string' ? payload.message.length : 0;
        // 只记录内置档位和模型别名，不记录账号、密钥、上游响应或用户配置地址。
        const route = tierOverride ? ` provider=${tierOverride.providerId} model=${tierOverride.model}` : '';
        log('WS', `>> chatResponse requestId=${effectiveRequestId} success=${payload.success} messageLength=${responseLength}${route}`, {
            source: 'server',
            scope: 'single',
            targetId: displayId || voiceOriginDisplayId || null,
            correlationId: effectiveRequestId
        });
        sendToControl(payload);
    };
    if (voiceOriginDisplayId && sendToControl) {
        sendToControl({
            type: 'chatInput',
            requestId: effectiveRequestId,
            content: displayContent || content,
            displayId: voiceOriginDisplayId,
            mode: messageMode,
            target: messageTarget,
            role: effectiveTemplateTarget,
            temporaryConversation: isTemporaryConversation,
            temporaryConversationId: isTemporaryConversation ? effectiveTemporaryConversationId : null
        });
    }
    const voiceGenerationToken = beginDisplayConversationTtsGeneration(voiceOriginDisplayId);
    const gameTrace = [];
    const imageScope = { mode: messageMode, target: messageTarget, sessionId: effectiveSessionId,
        templateId: effectiveTemplateTarget || 'default', profileName: userMessageRecord.profileName, replyToMessageId: userMessageRecord.id };
    const publishChatImage = message => {
        if (isTemporaryConversation && effectiveTemporaryConversationId === temporaryConversation.id) {
            const index = temporaryConversation.messages.findIndex(item => item.id === message.id);
            if (index < 0) appendTemporaryConversationMessage(message, effectiveTemporaryConversationId);
            else { temporaryConversation.messages[index] = { ...message }; broadcastTemporaryConversation('update'); }
        }
        const payload = { type: 'chatImageMessage', message,
            ...((message.imageGeneration||message.videoGeneration)?.source === 'main' ? { requestId: effectiveRequestId } : {}) };
        broadcastToControls(payload);
        if (preferredDisplayId) sendToDisplay(preferredDisplayId, payload);
    };
    const nativeImages = createNativeChatImages({ chat, assets: chatImageAssets, videoAssets:chatVideoAssets,
        waitVideo:(id,options)=>chatModelTierService.waitVideo(id,options),
        scope: { ...imageScope, name: effectiveTemplateTarget || '助手' }, requestId: effectiveRequestId,
        publish: publishChatImage, controllers: chatImageControllers,
        isCurrent: () => (!isTemporaryConversation || effectiveTemporaryConversationId === temporaryConversation.id)
            && chat.getHistory().some(message => message.id === userMessageRecord.id) });
    const motionTargets = [...new Set((displayIds?.length ? displayIds : [preferredDisplayId]).filter(Boolean))];
    for (const id of motionTargets) motionCoordinator.begin(id, effectiveRequestId, ttsConversationId);
    const imageTasks = createSubAiTaskService({
        workers: { '动作': (call, context) => {
            if (context.signal?.aborted) return;
            for (const id of motionTargets) motionCoordinator.request(id, effectiveRequestId, call);
        } }, chat, assets: chatImageAssets, videoAssets:chatVideoAssets,
        createVideo:(input,options)=>chatModelTierService.createVideo(input,options),waitVideo:(id,options)=>chatModelTierService.waitVideo(id,options), scope: imageScope, controllers: chatImageControllers,
        generate: (input, options) => chatModelTierService.generateImage(input, options), publish: publishChatImage
    });
    // 同一请求的游戏续轮共用开关，关闭时无需扫描历史图片或拼装动作库。
    const injectPrompt = chatModelTierService.subAiPromptEnabled();
    // 仅本地快选接收性能数据；请求期间切换设置不影响已开始的推理。
    let inferenceMetrics;
    const performanceModel = !tierOverride && chatModelTierService.localPerformanceEnabled()
        ? chatModelTierService.selection().modelName : null;
    const onInferenceMetrics = performanceModel ? metrics => {
        inferenceMetrics = metrics;
        if (!metrics.final) return;
        const speed = metrics.tokensPerSecond === null ? '-' : (metrics.estimated ? '约' : '') + metrics.tokensPerSecond;
        log('LLM', '本地推理 model=' + performanceModel + ' requestId=' + effectiveRequestId + ' 速度 ' + speed + ' tok/s 输入 ' +
            (metrics.inputTokens ?? '-') + ' 输出 ' + (metrics.outputTokens ?? '-') + ' tokens 首字 ' +
            (metrics.ttftMs ?? '-') + 'ms 总耗时 ' + metrics.totalMs + 'ms');
    } : undefined;
    const referenceImages = !injectPrompt ? [] : chat.getHistory().filter(item => item.mode === messageMode
        && (item.templateId || 'default') === (effectiveTemplateTarget || 'default')
        && (item.target || null) === (messageTarget || null)
        && (item.sessionId || 'default') === (effectiveSessionId || 'default'))
        .flatMap(item => (item.images || []).map(image => ({ ...image,
            origin: item.imageGeneration?.source === 'main' ? 'main' : item.imageGeneration ? 'subai' : 'user',
            originProfile: item.profileName }))).filter(image => image.id).slice(-32);
    const subAiChat = createSubAiChatBridge(chat, { injectPrompt, references: referenceImages,
        motionPrompt: !injectPrompt ? '' : motionTargets.map(id => motionCoordinator.prompt(id)).filter(Boolean).join("\n"),
        dispatch: (call, context) => imageTasks.dispatch(call, context) });
    const preview = createReasoningPreview(snapshot => {
        if (isTemporaryConversation && effectiveTemporaryConversationId !== temporaryConversation.id) return;
        sendToControl({ type: 'chatChunk', requestId: effectiveRequestId, ...snapshot,
            ...(inferenceMetrics ? { inferenceMetrics } : {}) });
    });
    const streamReply = () => runGameAwareChat({ chat: subAiChat, gameService: gomokuGame,
        getAvailableGames: id => getDisplayCapabilities(id)?.games || [],
        displayId: displayId || voiceOriginDisplayId, content,
        userText: internalGameUpdate ? '' : content,
        internalSignal: internalGameUpdate,
        options: {
        tierOverride,
        onInferenceMetrics,
        onReasoningEnd: preview.end,
        signal: nativeImages.signal,
        onContextUsage: usage => {
            const payload = { type: 'chatContextUsage', requestId: effectiveRequestId, live: true,
                scope: normalizeContextScope({ mode: messageMode, target: messageTarget, sessionId: effectiveSessionId }), usage };
            sendToControl(payload);
            if (preferredDisplayId && preferredDisplayId !== options.sourceDisplayId) sendToDisplay(preferredDisplayId, payload);
        },
        useTemplate: null,
        displayId: displayId,
        systemPrompt: systemPrompt,
        includeHistory: includeHistory,
        contextCount: contextCount,
        mode: messageMode,
        target: messageTarget,
        templateTarget: effectiveTemplateTarget,
        sessionId: effectiveSessionId,
        historyMessages: isTemporaryConversation
            ? getTemporaryConversationHistoryContext()
            : null,
        images: [...images.map((image, index) => ({ ...savedInputImages[index], ...image })), ...inputAttachments.filter(file => file.kind === 'image')],
        attachments: inputAttachments,
        contextImages: referenceImages
    }, callbacks: {
        onStatus: status => {
            if (!nativeImages.isCurrent() || nativeImages.signal.aborted) return;
            const payload = { type: 'chatStatus', requestId: effectiveRequestId, ...status };
            sendToControl(payload);
            if (preferredDisplayId && preferredDisplayId !== options.sourceDisplayId) sendToDisplay(preferredDisplayId, payload);
        },
        onVideos: event => { nativeImages.receiveVideos(event); },
        onImages: event => {
            nativeImages.receive(event);
        },
        onGameProtocol: entry => {
            gameTrace.push(entry);
            const payload = { type: 'chatGameProtocol', requestId: effectiveRequestId,
                displayId: preferredDisplayId, ...entry };
            sendToControl(payload);
            if (preferredDisplayId && preferredDisplayId !== options.sourceDisplayId) {
                sendToDisplay(preferredDisplayId, payload);
            }
        },
        onChunk: preview.chunk,
        onSentence: (sentence, _fullMessage, _fullReasoning, _fullSpeech, speechPhase = 'answer', subtitle = null) => {
            if (isTemporaryConversation && effectiveTemporaryConversationId !== temporaryConversation.id) return;
            if (speechPhase === 'think') return;
            if (!tts || isPunctuationOnly(sentence)) return;
            if (isRepairModeTtsSuppressed() && !allowRepairModeTts) return;
            if (!isCurrentChatTtsGeneration(ttsToken, speechPhase)) return;
            if (speechPhase === 'answer' && ttsToken?.conversationId) {
                const previousState = chatTtsGenerationStates.get(ttsToken.conversationId);
                if (!previousState?.answerStarted) {
                    markChatTtsAnswerStarted(ttsToken);
                    stopChatTtsPlayback({
                        conversationId: ttsConversationId,
                        phase: 'think',
                        displayId,
                        displayIds,
                        playOnControl,
                        sendToControl
                    });
                }
            }
            const ttsPhase = speechPhase === 'think' ? 'think' : 'answer';
            const deliveryPromise = ttsScheduler.enqueue(async () => {
                if (isTemporaryConversation && effectiveTemporaryConversationId !== temporaryConversation.id) return null;
                if (isRepairModeTtsSuppressed() && !allowRepairModeTts) return null;
                if (!isCurrentChatTtsGeneration(ttsToken, ttsPhase)) return null;
                return generateChatTtsActions({ sentence, subtitle, phase: ttsPhase, conversationId: ttsConversationId,
                    stripMarkdown, generate: cleanText => generateTtsWithFallback(cleanText, undefined, undefined, preferredDisplayId,
                        { ...replyTtsOptions, signal: ttsToken?.signals?.[ttsPhase] }),
                    send: message => {
                        if (playOnControl) sendToControl(message);
                        else {
                            const targets = routeVoiceToPreferredDisplay ? [resolveCurrentVoicePlaybackTarget(preferredDisplayId)]
                                : displayIds.length ? displayIds : [displayId];
                            for (const target of targets.filter(Boolean)) sendToDisplay(target, message);
                        }
                    } });
            }).then((result) => {
                if (!result || (isRepairModeTtsSuppressed() && !allowRepairModeTts)) return;
                if (!isCurrentChatTtsGeneration(ttsToken, ttsPhase)) return;
                const { audioPath, sentence } = result;
                const fileName = path.basename(audioPath);
                const audioUrl = `/uploads/tts/${fileName}`;
                const ttsMetadata = { ...(ttsConversationId
                    ? { chatTtsConversationId: ttsConversationId, chatTtsPhase: ttsPhase } : {}),
                    ...(result.ttsAction ? { ttsAction: result.ttsAction } : {}),
                    ...(result.subtitle ? { subtitle: result.subtitle, speech: result.speech } : {}) };

                if (playOnControl) {
                    sendToControl({ type: 'playOnControl', audioUrl, text: sentence, ...ttsMetadata });
                } else if (routeVoiceToPreferredDisplay) {
                    const targetDisplayId = resolveCurrentVoicePlaybackTarget(preferredDisplayId);
                    if (!targetDisplayId) {
                        log('TTS', '没有可用语音播放显示端，跳过语音聊天 TTS');
                        return;
                    }
                    const sent = sendToDisplay(targetDisplayId, {
                        type: 'tts',
                        action: 'playAudio',
                        audioUrl: audioUrl,
                        text: sentence,
                        ...ttsMetadata,
                        voiceConversationDisplayId: voiceOriginDisplayId || displayId || null
                    });
                    if (sent) {
                        rememberVoicePlaybackTarget(
                            voiceOriginDisplayId || displayId || preferredDisplayId,
                            targetDisplayId
                        );
                    }
                } else if (displayIds.length > 0) {
                    for (const tid of displayIds) {
                        sendToDisplay(tid, {
                            type: 'tts',
                            action: 'playAudio',
                            audioUrl: audioUrl,
                            text: sentence,
                            ...ttsMetadata,
                            voiceConversationDisplayId: voiceOriginDisplayId || displayId || null
                        });
                    }
                } else if (displayId) {
                    sendToDisplay(displayId, {
                        type: 'tts',
                        action: 'playAudio',
                        audioUrl: audioUrl,
                        text: sentence,
                        ...ttsMetadata,
                        voiceConversationDisplayId: voiceOriginDisplayId || displayId || null
                    });
                }
            }).catch(err => {
                if (!isCurrentChatTtsGeneration(ttsToken, ttsPhase)) return;
                logError('Chat', `TTS生成失败: ${err.message}`);
            });
            // 调度器空闲可能先于 enqueue 的 then 回调；保留回调 Promise，确保音频已下发后才释放会话计时暂停。
            pendingTtsDeliveryPromises.push(deliveryPromise);
        },
        onComplete: (fullMessage, history, reasoning, speech) => {
            const timing = preview.complete();
            // 旧模型的 speech 可能把推理和正文拼在一起，回放只保存已过滤的答案。
            if (reasoning) speech = fullMessage;
            if (!nativeImages.isCurrent() || nativeImages.signal.aborted) {
                nativeImages.fail('聊天已清空或取消');
                return;
            }
            if (!isTemporaryConversation || effectiveTemporaryConversationId === temporaryConversation.id) {
                const finalRecord = {
                    role: 'assistant',
                    name: effectiveTemplateTarget || '助手',
                    content: fullMessage,
                    reasoning,
                    speech,
                    gameTrace,
                    ...timing,
                    ...(inferenceMetrics?.final ? { inferenceMetrics } : {}),
                    mode: messageMode,
                    // 将本轮输入绑定到回复，历史回放不会借用另一轮或另一会话的最新输入。
                    replyToMessageId: userMessageRecord?.id || null,
                    target: messageTarget,
                    sessionId: effectiveSessionId,
                    templateId: effectiveTemplateTarget || 'default'
                };
                const assistantMessageRecord = nativeImages.hasRecord()
                    ? nativeImages.complete(finalRecord) : chat.addMessage(finalRecord);
                if (isTemporaryConversation && assistantMessageRecord && !nativeImages.hasRecord()) {
                    appendTemporaryConversationMessage(assistantMessageRecord, effectiveTemporaryConversationId);
                }
            }
            
            sendChatResponse({
                type: 'chatResponse',
                requestId: effectiveRequestId,
                success: true,
                message: fullMessage,
                reasoning,
                speech,
                ...timing,
                ...(inferenceMetrics?.final ? { inferenceMetrics } : {}),
                history: isTemporaryConversation ? [] : chat.getHistory(),
                temporaryConversation: isTemporaryConversation,
                temporaryConversationId: isTemporaryConversation ? effectiveTemporaryConversationId : null,
                conversation: isTemporaryConversation ? getTemporaryConversationSnapshot() : null
            });
            // 有语音播放能力的来源端已经通过 tts/playAudio 收到回复；只有无语音能力时
            // 才发送 response 文字兜底，避免同一条普通聊天同时出现 TTS 文字和响应弹窗。
            if (voiceOriginDisplayId && !hasManualVoicePlayback(voiceOriginDisplayId)) {
                sendToDisplay(voiceOriginDisplayId, {
                    type: 'voiceCommand',
                    action: 'response',
                    text: fullMessage,
                    detailText: speech || fullMessage
                });
            }
        },
        onError: (error) => {
            nativeImages.fail(error);
            sendChatResponse({
                ...(tierOverride?.loginRecovery ? { loginRecovery: tierOverride.loginRecovery } : {}),
                type: 'chatResponse',
                requestId: effectiveRequestId,
                success: false,
                error,
                temporaryConversation: isTemporaryConversation,
                temporaryConversationId: isTemporaryConversation ? effectiveTemporaryConversationId : null
            });
        }
    } });
    try {
        await streamReply();
    } finally {
        try {
            await nativeImages.wait();
            if (ttsScheduler) await ttsScheduler.waitForIdle();
            await Promise.allSettled(pendingTtsDeliveryPromises);
        } finally {
            endDisplayConversationTtsGeneration(voiceOriginDisplayId, voiceGenerationToken);
        }
    }
}

async function sendSearchTts(text, options = {}) {
    const {
        targetDisplayId = null,
        playOnControl = false,
        isDisplayVoiceInput = false,
        sendToControl
    } = options;
    if (!text) return;
    if (isRepairModeTtsSuppressed()) return;

    if (playOnControl) {
        await sendControlVoiceTtsSentences(text, sendToControl);
        return;
    }

    if (isDisplayVoiceInput) {
        await sendVoiceInputTtsSentences(text, targetDisplayId);
        return;
    }

    if (targetDisplayId) {
        await sendVoiceCommandTtsSentences(text, targetDisplayId);
    }
}

async function handleLlmSearchCommand(options = {}) {
    const {
        query = '',
        targetDisplayId = null,
        playOnControl = false,
        isDisplayVoiceInput = false,
        sendToControl
    } = options;
    const normalizedQuery = String(query || '').trim();
    const requestId = generateCorrelationId('search');
    const searchingText = `正在搜索${normalizedQuery || '相关信息'}`;
    const sendChannel = (payload) => {
        sendToControl({
            type: 'searchChannel',
            requestId,
            query: normalizedQuery,
            timestamp: Date.now(),
            ...payload
        });
    };

    sendChannel({
        status: 'started',
        content: searchingText,
        result: null,
        error: null
    });
    try {
        await sendSearchTts(searchingText, {
            targetDisplayId,
            playOnControl,
            isDisplayVoiceInput,
            sendToControl
        });
    } catch (error) {
        logError('Search', `搜索开始提示TTS失败: ${error.message}`);
    }

    const activeProfile = chat.getProfileByName(chat.getActiveProfile());
    const useEphemeralAgent = activeProfile?.mode === 'agent'
        && ['pi', 'codex'].includes(activeProfile?.backend);
    const prompt = normalizedQuery ? `搜索：${normalizedQuery}` : '帮我搜索一些信息';
    const searchSystemPrompt = '你是独立搜索助手。只处理当前搜索请求，使用可用的只读网络搜索工具获取信息；不要引用或猜测其他聊天内容，回答时给出简洁、准确的搜索结果。';
    let result;

    try {
        result = await chat.chatStream(prompt, {
            systemPrompt: searchSystemPrompt,
            includeHistory: false,
            contextCount: 0,
            mode: 'search',
            target: null,
            sessionId: requestId,
            conversationKey: `search:${requestId}`,
            ephemeral: useEphemeralAgent
        }, {
            onChunk: (chunk, fullMessage) => {
                sendChannel({
                    status: 'running',
                    content: fullMessage || chunk,
                    result: null,
                    error: null
                });
            }
        });

        if (!result?.success || !String(result.message || '').trim()) {
            throw new Error(result?.error || '搜索返回空结果');
        }

        const responseText = String(result.message).trim();
        const searchResult = {
            type: 'agent_answer',
            content: responseText
        };
        voiceCommand.recordSearchHistory(normalizedQuery, searchResult);
        sendChannel({
            status: 'completed',
            content: responseText,
            result: searchResult,
            error: null
        });

        try {
            await sendSearchTts(responseText, {
                targetDisplayId,
                playOnControl,
                isDisplayVoiceInput,
                sendToControl
            });
        } catch (error) {
            logError('Search', `搜索结果TTS失败: ${error.message}`);
        }

        if (!playOnControl && targetDisplayId && sendToDisplay) {
            sendToDisplay(targetDisplayId, {
                type: 'voiceCommand',
                action: 'response',
                text: responseText,
                detailText: responseText
            });
        }
    } catch (error) {
        sendChannel({
            status: 'failed',
            content: '搜索失败，请稍后再试',
            result: null,
            error: error.message
        });
        logError('Search', `LLM 搜索失败: ${error.message}`);
    }
}

const deviceEventDebounce = new Map();
const DEVICE_EVENT_DEBOUNCE_MS = 30000;

setInterval(() => {
    const now = Date.now();
    for (const [key, time] of deviceEventDebounce) {
        if (now - time > DEVICE_EVENT_DEBOUNCE_MS) {
            deviceEventDebounce.delete(key);
        }
    }
}, 1 * 60 * 1000);

async function executeDeviceEvent(ip, eventType, displayId) {
    try {
        const debounceKey = `${ip}_${eventType}`;
        const lastTime = deviceEventDebounce.get(debounceKey) || 0;
        if (Date.now() - lastTime < DEVICE_EVENT_DEBOUNCE_MS) {
            log('设备', `防抖跳过: ${ip} ${eventType}，距上次 ${Math.round((Date.now() - lastTime) / 1000)}s`);
            return;
        }
        deviceEventDebounce.set(debounceKey, Date.now());
        
        const eventConfig = config.getDeviceEvent(ip);
        let command = eventConfig[eventType];
        
        if (!command) {
            const defaultConfig = config.getDeviceEvent('default');
            command = defaultConfig[eventType];
        }
        
        if (!command) return;
        
        log('设备', `${ip} ${eventType}: ${command}`);
        
        let targetDisplayId = displayId;
        if (eventType === 'onDisconnect') {
            const disconnectedDisplay = displayClients.get(displayId);
            if (disconnectedDisplay) {
                // 显示端还在 displayClients 中，正常发送
            } else {
                // 显示端已断开，找其他在线显示端
                let found = false;
                for (const [id, data] of displayClients) {
                    if (data.ws.readyState === WebSocket.OPEN) {
                        targetDisplayId = id;
                        found = true;
                        log('设备', `原显示端已断开，转发到显示端 ${id}`);
                        break;
                    }
                }
                if (!found) {
                    log('设备', '没有在线显示端，跳过语音播报');
                    broadcastToControls({
                        type: 'deviceEventExecuted',
                        ip: ip,
                        eventType: eventType,
                        command: command,
                        result: null,
                        timestamp: Date.now()
                    });
                    return;
                }
            }
        }
        
        const sendToControl = (msg) => {
            broadcastToControls(msg);
        };
        
        const result = await voiceCommand.processVoiceCommand(command, targetDisplayId, null);
        
        if (!result) return;
        
        if (result.type === 'showHelp') {
            sendToControl({ type: 'showHelp' });
        } else if (result.type === 'commands') {
            await voiceCommand.executeCommands(result.actions, targetDisplayId, {
                onChat: async (message, systemPrompt, skipHistory) => {
                    await handleChatMessage({
                        content: message,
                        displayId: targetDisplayId,
                        systemPrompt: systemPrompt,
                        skipHistory: skipHistory || false,
                        sendToControl: sendToControl
                    });
                },
                onSearch: async (searchResult) => {
                    await handleLlmSearchCommand({
                        query: searchResult.query,
                        targetDisplayId,
                        sendToControl
                    });
                },
                onShowHelp: () => {
                    sendToControl({ type: 'showHelp' });
                },
                onModeChange: (mode, target) => {
                    sendToControl({ type: mode, target: target });
                },
                onSystemMessage: (content) => {
                    sendToControl({ type: 'systemMessage', content: content });
                }
            });
        } else if (result.type === 'search') {
            await handleLlmSearchCommand({
                query: result.query,
                targetDisplayId,
                sendToControl
            });
        } else if (result.type === 'chat') {
            await handleChatMessage({
                content: result.message,
                displayId: targetDisplayId,
                systemPrompt: result.systemPrompt,
                sendToControl: sendToControl
            });
        }
        
        broadcastToControls({
            type: 'deviceEventExecuted',
            ip: ip,
            eventType: eventType,
            command: command,
            result: result,
            timestamp: Date.now()
        });
    } catch (err) {
        logError('设备', `执行失败 ${ip} ${eventType}: ${err.message}`);
    }
}

function updateVoiceDisplayConfig(localIP, port, protocol) {
    const configPath = path.join(PROJECT_ROOT, 'src', 'apps', 'voice-display-node', 'config.json');
    try {
        // 本机播放器路径、图形会话认证与语音设置属于设备，服务端只更新连接地址和缺失默认值。
        let existingConfig = {};
        if (fs.existsSync(configPath)) {
            const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('子显示端配置必须为对象');
            existingConfig = parsed;
        }
        const config = {
            displayId: 'voice-display-node-1',
            vadThreshold: 0.01,
            ...existingConfig,
            serverUrl: `${protocol}://${localIP}:${port}`
        };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
        log('子显示端', `配置已更新: ${protocol}://${localIP}:${port}`);
    } catch (err) {
        logError('子显示端', `配置更新失败: ${err.message}`);
    }
}

setInterval(() => {
    tts.cleanupOldTtsFiles();
}, 5 * 60 * 1000);

const SUB_DISPLAY_TIMEOUT_MS = 3 * 60 * 1000;
const SUB_DISPLAY_CHECK_INTERVAL_MS = 30 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [displayId, displayData] of displayClients) {
        if (displayData.isSubDisplay && displayData.lastSeen) {
            const elapsed = now - displayData.lastSeen;
            if (elapsed > SUB_DISPLAY_TIMEOUT_MS) {
                log('子显示端', `${displayId} 超过3分钟未响应，执行离线指令`);
                
                const disconnectedIP = displayData.ip;
                executeDeviceEvent(disconnectedIP, 'onDisconnect', displayId);
                
                clearVoicePlaybackTargetsForDisplay(displayId);
                clearLlmLogBuffersForDisplay(displayId);
                displayClients.delete(displayId);
                if (wsServer) {
                    wsServer.handleDisplayDisconnect(displayId);
                }
                log('子显示端', `${displayId} 已强制断开，当前连接数: ${displayClients.size}`);
                broadcastDisplayList();
            }
        }
    }
}, SUB_DISPLAY_CHECK_INTERVAL_MS);

setInterval(() => {
    const deadDisplays = [];
    displayClients.forEach((data, id) => {
        if (data.ws.readyState !== WebSocket.OPEN && data.ws.readyState !== WebSocket.CONNECTING) {
            deadDisplays.push(id);
        }
    });
    deadDisplays.forEach(id => {
        clearLlmLogBuffersForDisplay(id);
        displayClients.delete(id);
        rejectPendingVisionRequestsForDisplay(id);
        if (wsServer) {
            wsServer.handleDisplayDisconnect(id);
        }
    });
    if (deadDisplays.length > 0) {
        log('内存', `清理了 ${deadDisplays.length} 个已断开但未清理的显示端连接`);
        broadcastDisplayList();
    }

    const deadControls = [];
    controlClients.forEach(ws => {
        if (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING) {
            deadControls.push(ws);
        }
    });
    deadControls.forEach(ws => {
        controlClients.delete(ws);
        if (wsServer) {
            wsServer.handleControlDisconnect(ws);
        }
    });
    if (deadControls.length > 0) {
        log('内存', `清理了 ${deadControls.length} 个已断开但未清理的控制端连接`);
    }
}, 1 * 60 * 1000);

let heavyMemoryCheckCount = 0;
setInterval(() => {
    const usage = process.memoryUsage();
    const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1) + 'MB';
    log('内存', `RSS: ${mb(usage.rss)} | Heap: ${mb(usage.heapUsed)}/${mb(usage.heapTotal)} | External: ${mb(usage.external)} | ArrayBuffers: ${mb(usage.arrayBuffers || 0)}`);

    const rssMB = usage.rss / 1024 / 1024;
    if (rssMB > 500) {
        heavyMemoryCheckCount++;
        logError('内存', `RSS超过500MB (${rssMB.toFixed(1)}MB)`);
        log('内存', `连接状态 - 显示端: ${displayClients.size} | 控制端: ${controlClients.size} | 设备事件防抖: ${deviceEventDebounce.size}`);
        log('内存', `RSS分布: ${getRssLayout()}`);
        // smaps 解析和 GC 每 5 分钟执行一次，避免频繁 CPU 尖峰
        if (heavyMemoryCheckCount % 5 === 1) {
            log('内存', `Top RSS区段: ${getTopSmapsRss()}`);
            if (global.gc) {
                global.gc();
                const afterGc = process.memoryUsage();
                log('内存', `GC后 RSS: ${mb(afterGc.rss)} | Heap: ${mb(afterGc.heapUsed)}/${mb(afterGc.heapTotal)}`);
            }
        }
    } else {
        heavyMemoryCheckCount = 0;
    }

    if (wsServer && wsServer.bus && typeof wsServer.bus.trimStats === 'function') {
        wsServer.bus.trimStats();
    }
}, 1 * 60 * 1000);

setInterval(() => {
    try {
        const tempDirs = [ASR_TEMP_DIR, HTTP_UPLOAD_TEMP_DIR];
        const now = Date.now();
        const maxAge = 30 * 60 * 1000;
        let totalCleaned = 0;
        
        tempDirs.forEach(dir => {
            if (!fs.existsSync(dir)) return;
            const files = fs.readdirSync(dir);
            files.forEach(f => {
                const filePath = path.join(dir, f);
                try {
                    const stat = fs.statSync(filePath);
                    if (now - stat.mtimeMs > maxAge) {
                        const size = stat.size;
                        fs.unlinkSync(filePath);
                        totalCleaned++;
                        log('系统', `清理临时文件: ${f} (${formatFileSize(size)})`);
                    }
                } catch (e) {}
            });
        });

        if (totalCleaned > 0) {
            log('系统', `清理临时文件完毕: 共${totalCleaned}个`);
        }
    } catch (err) {
    }
}, 10 * 60 * 1000);
