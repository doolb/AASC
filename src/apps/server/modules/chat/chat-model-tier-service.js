'use strict';

// 从同一份开发映射读取档位；当前普通 LLM profile.model 是权威模型名。
const { PROVIDER_TIERS, tierRequestModel } = require('../chat2api/chat2api-default-model-mappings');
const { VIDEO_MODELS, resolveVideoModel } = require('../chat2api/chat2api-video-catalog');
const { IMAGE_MODELS, resolveImageModel } = require('../chat2api/chat2api-image-catalog');
const { createMotionModelService } = require('../sub-ai/motion-model-service');
const TIERS = Object.freeze(['mini', 'flash', 'pro']);
const CONFIG_KEY = 'chat.modelTierSelection';
function identifyModel(modelName) {
    const name = String(modelName || '').trim().toLowerCase();
    if (!name) return null;
    for (const [providerId, mapping] of Object.entries(PROVIDER_TIERS)) {
        const tier = TIERS.find(tier => {
            const aliases = [mapping.models[tier], tierRequestModel(providerId, tier)];
            return aliases.some(alias => alias.toLowerCase() === name);
        });
        if (tier) return { providerId, tier };
    }
    return null;
}

function normalizeSelection(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const tiersByProvider = {};
    for (const [providerId, mapping] of Object.entries(PROVIDER_TIERS)) {
        const configured = source.tiersByProvider?.[providerId];
        tiersByProvider[providerId] = TIERS.includes(configured) ? configured : mapping.defaultTier;
    }
    return {
        providerId: Object.hasOwn(PROVIDER_TIERS, source.providerId) ? source.providerId : null,
        tiersByProvider
    };
}

// Responses 客户端会追加 /responses。仅使用服务端监听信息，忽略控制端提交的地址和凭据。
function chatConnection(apiUrl, images, videos = false) {
    return { apiUrl, protocol: 'openai-responses', apiKey: '', supportsImageUpload: images, supportsVideoUpload: videos };
}
function proxyBaseUrl(address) {
    if (!address?.port) return null;
    const host = address.address || '127.0.0.1';
    const target = { '0.0.0.0': '127.0.0.1', '::': '::1' }[host] || host;
    return `http://${target.includes(':') ? '[' + target + ']' : target}:${address.port}/v1`;
}
function createChatModelTierService({ config, getRuntime, getActiveProfile, saveActiveModel, broadcast,
    getLocalGateway = () => null, getLoginInstance = () => null }) {
    const motion = createMotionModelService({ config, getRuntime });
    const selection = () => {
        const active = getActiveProfile() || {};
        const stored = config.get(CONFIG_KEY);
        const preference = normalizeSelection(stored);
        if (active.mode !== 'agent' && stored?.providerId === 'local' && stored.localModel === active.model
            && stored.localUrl === active.apiUrl) {
            return { ...preference, providerId: 'local', modelName: active.model, requestModelName: null,
                profileName: active.name || '', profileMode: 'llm' };
        }
        const identified = active.mode === 'agent' ? null : identifyModel(active.model);
        if (identified) preference.tiersByProvider[identified.providerId] = identified.tier;
        return { ...preference, providerId: identified?.providerId || null,
            modelName: active.model || '',
            requestModelName: identified ? tierRequestModel(identified.providerId, identified.tier) : null,
            profileName: active.name || '', profileMode: active.mode || 'llm' };
    };
    // 独立于档位保存，避免切换本地模型或网页档位时覆盖其他 Provider 的偏好。
    const performanceKey = 'chat.localPerformanceEnabled';
    const localPerformanceEnabled = () => selection().providerId === 'local' && config.get(performanceKey) !== false;
    const promptKey = 'chat.subAiPromptByProvider';
    function promptPreferences() {
        const stored = config.get(promptKey);
        return Object.fromEntries(['local', ...Object.keys(PROVIDER_TIERS)]
            .filter(id => typeof stored?.[id] === 'boolean').map(id => [id, stored[id]]));
    }
    function subAiPromptEnabled(providerId = selection().providerId) {
        if (!providerId) return true;
        return promptPreferences()[providerId] ?? (providerId !== 'local');
    }
    let updating = Promise.resolve();

    async function availableProviders() {
        const runtime = getRuntime();
        if (!runtime?.getStatus?.().running) return [];
        const [accounts, providers] = await Promise.all([
            runtime.dataStore.listAccounts(), runtime.providerRegistry.listProviders()
        ]);
        const enabledIds = new Set(accounts.filter(account => account.enabled !== false && account.secretConfigured !== false
            && (!account.status || account.status === 'active')).map(account => account.providerId));
        return providers.filter(provider => Object.hasOwn(PROVIDER_TIERS, provider.id)
            && provider.enabled !== false && enabledIds.has(provider.id)).map(provider => ({
            id: provider.id, name: PROVIDER_TIERS[provider.id].label
        }));
    }

    const imageSelection = () => config.get('chat.imageSelection') || { providerId: null, model: null };
    async function imageProviders() {
        const runtime = getRuntime();
        if (!runtime?.getStatus?.().running) return [];
        const accounts = await runtime.dataStore.listAccounts();
        return [...new Set(IMAGE_MODELS.map(model => model.providerId))]
            .filter(id => accounts.some(account => account.providerId === id && account.enabled !== false
                && account.secretConfigured !== false && (!account.status || account.status === 'active')))
            .map(id => ({ id, name: PROVIDER_TIERS[id]?.label || id,
                models: IMAGE_MODELS.filter(model => model.providerId === id).map(({ id, name, referenceLimit = 0 }) => ({ id, name, referenceLimit })) }));
    }
    const videoSelection = () => config.get('chat.videoSelection') || { providerId:null, model:null };
    async function videoProviders() {
        const runtime=getRuntime();
        if(!runtime?.getStatus?.().running || !runtime.videoService)return [];
        const [accounts, providers]=await Promise.all([runtime.dataStore.listAccounts(),runtime.providerRegistry.listProviders()]);
        return [...new Set(VIDEO_MODELS.map(model=>model.providerId))].filter(id=>providers.some(p=>p.id===id&&p.enabled!==false)
            &&accounts.some(account=>account.providerId===id&&account.enabled!==false&&account.secretConfigured!==false&&(!account.status||account.status==='active')))
            .map(id=>({id,name:PROVIDER_TIERS[id]?.label||id,models:VIDEO_MODELS.filter(model=>model.providerId===id).map(({id,name,referenceLimit})=>({id,name,referenceLimit}))}));
    }
    async function createVideo(input,options) {
        const runtime=getRuntime();
        if(!runtime?.getStatus?.().running||!runtime.videoService)throw new Error('Chat2API生视频服务尚未运行');
        return runtime.videoService.create({...input,model:videoSelection().model},options);
    }
    async function waitVideo(id,options) {
        const runtime=getRuntime();
        if(!runtime?.videoService)throw new Error('Chat2API生视频服务尚未运行');
        return runtime.videoService.wait(id,options);
    }
    async function snapshot(extra = {}) {
        const local = getLocalGateway();
        const runtime = getRuntime();
        const status = runtime?.getStatus?.();
        const instanceId = status?.running && getLoginInstance(status.address?.port);
        const loginProviders = instanceId ? (await runtime.providerRegistry.listProviders())
            .filter(provider => provider.enabled !== false && Object.hasOwn(PROVIDER_TIERS, provider.id))
            .map(({ id }) => ({ id, name: PROVIDER_TIERS[id].label })) : [];
        const current = selection();
        const connectionUrl = current.providerId === 'local' ? local?.apiUrl : proxyBaseUrl(status?.address);
        return { type: 'chatModelTierConfig', selection: current, providers: await availableProviders(),
            localPerformanceEnabled: localPerformanceEnabled(),
            subAiPromptEnabled: subAiPromptEnabled(current.providerId),
            local, loginProviders, loginInstanceId: instanceId || null,
            connectionUrl: current.providerId ? connectionUrl : null,
            uploadCapabilities: { images: getActiveProfile()?.supportsImageUpload !== false, videos: getActiveProfile()?.supportsVideoUpload === true,
                disabled: getActiveProfile()?.mode === 'agent' },
            imageSelection: imageSelection(), imageProviders: await imageProviders(),
            videoSelection:videoSelection(),videoProviders:await videoProviders(),
            motionSelection: motion.selection(), motionRevision: motion.revision(), motionProviders: await motion.providers(), ...extra };
    }
    async function generateImage(input, options) {
        const runtime = getRuntime();
        if (!runtime?.getStatus?.().running || !runtime.imageService) throw new Error('Chat2API 生图服务尚未运行');
        return runtime.imageService.generate({ ...input, model: imageSelection().model }, options);
    }

    async function sendSnapshot(ws, extra = {}) {
        try {
            if (ws.readyState === 1) ws.send(JSON.stringify(await snapshot(extra)));
        } catch (error) {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chatModelTierConfig', selection: selection(),
                providers: [], success: false, message: error.message, ...extra }));
        }
    }

    async function update(data) {
        const task = async () => {
            if (data?.purpose === 'localPerformance') {
                if (data.providerId !== 'local' || selection().providerId !== 'local' || typeof data.enabled !== 'boolean') {
                    throw new Error('请在当前本地 LLM 下设置推理性能显示');
                }
                if (await config.set(performanceKey, data.enabled) === false) throw new Error('推理性能设置保存失败');
                const message = await snapshot({ success: true, requestId: data.requestId });
                broadcast(message);
                return message;
            }
            if (data?.purpose === 'subAiPrompt') {
                const { providerId, enabled } = data;
                if (!providerId || providerId !== selection().providerId || typeof enabled !== 'boolean') {
                    throw new Error('当前 Provider 已变化或 SubAI 开关无效，请重新选择');
                }
                if (await config.set(promptKey, { ...promptPreferences(), [providerId]: enabled }) === false) {
                    throw new Error('SubAI 提示词设置保存失败');
                }
                const message = await snapshot({ success: true, requestId: data.requestId });
                broadcast(message);
                return message;
            }
            if (data?.purpose === 'motion') {
                await motion.update(data);
                const message = await snapshot({ success: true, requestId: data.requestId });
                broadcast(message); return message;
            }
            if(data?.purpose==='video') {
                const model=resolveVideoModel(data.model);
                if(model.providerId!==data.providerId||!(await videoProviders()).some(provider=>provider.id===model.providerId))throw new Error('生视频Provider未登录或模型不匹配');
                if(await config.set('chat.videoSelection',{providerId:model.providerId,model:model.id})===false)throw new Error('生视频设置保存失败');
                const current=await snapshot({success:true});broadcast(current);return current;
            }
            if (data?.purpose === 'image') {
                const model = resolveImageModel(data.model);
                if (model.providerId !== data.providerId || !(await imageProviders()).some(p => p.id === model.providerId)) {
                    throw new Error('生图 Provider 未登录或模型不匹配');
                }
                const saved = await config.set('chat.imageSelection', { providerId: model.providerId, model: model.id });
                if (saved === false) throw new Error('生图设置保存失败');
                const message = await snapshot({ success: true, requestId: data.requestId });
                broadcast(message);
                return message;
            }
            if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'providerId')) {
                throw new Error('缺少 Provider 选择');
            }
            const providerId = data.providerId;
            if (providerId === 'local') {
                const local = getLocalGateway();
                if (!local?.running) throw new Error('请先启动本地 LLM 网关');
                const model = local.models.find(item => item.id === data.model);
                if (!model) throw new Error('本地模型尚未就绪，请检查设备和模型加载状态');
                const active = getActiveProfile();
                if (!active || active.mode === 'agent') throw new Error('当前配置不是普通 LLM');
                await saveActiveModel(model.id, { providerId, localModel: model.id, localUrl: local.apiUrl,
                    tiersByProvider: selection().tiersByProvider }, chatConnection(local.apiUrl, model.images));
                const message = await snapshot({ success: true, requestId: data.requestId });
                broadcast(message);
                return message;
            }
            if (!Object.hasOwn(PROVIDER_TIERS, providerId)) {
                throw new Error('Provider 没有三档映射');
            }
            if (Object.hasOwn(data, 'tier') && !TIERS.includes(data.tier)) {
                throw new Error('模型档位不合法');
            }
            const runtime = getRuntime();
            const providers = await availableProviders();
            if (!providers.some(provider => provider.id === providerId)) {
                throw new Error('Provider 未登录或不可用');
            }
            const active = getActiveProfile();
            if (!active || active.mode === 'agent') throw new Error('当前配置不是普通 LLM');
            const current = selection();
            const next = { providerId, tiersByProvider: { ...current.tiersByProvider } };
            const tier = data.tier || current.tiersByProvider[providerId];
            next.tiersByProvider[providerId] = tier;
            // 当前 LLM 配置保存真实提交给 Chat2API 的请求名；旧配置名称继续用于档位识别。
            const requestModel = tierRequestModel(providerId, tier);
            // 查询账号期间任务可能停止或重启，绝不能沿用上一个服务的 URL 或密钥。
            const status = runtime?.getStatus?.();
            if (runtime !== getRuntime() || !status?.running || !status.address?.port) throw new Error('Chat2API 代理已变化，请重新选择');
            const address = status.address;
            if (data.loginInstanceId && data.loginInstanceId !== getLoginInstance(address?.port)) throw new Error('登录实例已切换，请重新选择');
            const apiUrl = proxyBaseUrl(address);
            await saveActiveModel(requestModel, next, chatConnection(apiUrl, true, providerId === 'glm'));
            const message = await snapshot({ success: true, requestId: data.requestId });
            broadcast(message);
            return message;
        };
        const result = updating.then(task);
        updating = result.catch(() => {});
        return result;
    }

    async function resolveForChat() {
        const current = selection();
        if (current.profileMode === 'agent') return null;
        if (!current.providerId || current.providerId === 'local') return null;
        const runtime = getRuntime();
        if (!runtime?.getStatus?.().running) throw new Error('Chat2API 代理尚未运行');
        if (!(await availableProviders()).some(provider => provider.id === current.providerId)) {
            throw new Error('当前模型 Provider 未登录或不可用');
        }
        const tier = current.tiersByProvider[current.providerId];
        const model = tierRequestModel(current.providerId, tier);
        if (!model) throw new Error('当前 Provider 没有此档位映射');
        // 仅本次聊天可携带恢复入口。按实际调度账号回到同一实例，不传递任何上游错误体。
        let loginRecovery;
        const observeStream = async function* (stream) {
            try { yield* stream; }
            catch (error) {
                if (current.providerId === 'qwen' && error.qwenAccountId && getRuntime() === runtime
                    && ['qwen_login_required', 'qwen_risk_control'].includes(error.code)) {
                    const instanceId = getLoginInstance(runtime.getStatus().address?.port);
                    if (instanceId) loginRecovery = { providerId: 'qwen', instanceId, accountId: error.qwenAccountId };
                }
                throw error;
            }
        };
        return {
            get loginRecovery() { return loginRecovery; },
            providerId: current.providerId, tier, model,
            client: {
                async uploadFile(file, options = {}) {
                    if (!runtime.inputFiles?.put) throw new Error('当前Chat2API实例尚未接入视频文件上传');
                    return runtime.inputFiles.put(file, options);
                },
                async request(payload, options = {}) {
                    const result = await runtime.responsesService.createResponse({ ...payload, model }, { signal: options.signal, onStatus: options.onStatus });
                    return result.body;
                },
                async stream(payload, onEvent, options = {}) {
                    const result = await runtime.responsesService.createResponse({ ...payload, model, stream: true }, {
                        signal: options.signal, onStatus: status => onEvent({ type: 'response.progress', ...status }) });
                    let completed = false;
                    for await (const event of observeStream(result.stream)) {
                        onEvent(event);
                        if (event.type === 'response.failed') {
                            const error = new Error(event.error?.message || 'Chat2API 回复失败');
                            error.code = event.error?.code || 'response_failed';
                            error.statusCode = event.error?.statusCode || 502;
                            throw error;
                        }
                        if (event.type === 'response.completed') completed = true;
                    }
                    if (!completed) {
                        const error = new Error('Chat2API 回复流提前结束');
                        error.code = 'responses_stream_interrupted';
                        throw error;
                    }
                }
            }
        };
    }

    return { motion, localPerformanceEnabled, subAiPromptEnabled, snapshot, sendSnapshot, update, resolveForChat, selection, availableProviders, imageSelection, generateImage, videoSelection, createVideo, waitVideo };
}

module.exports = { PROVIDER_TIERS, TIERS, identifyModel, normalizeSelection, createChatModelTierService };
