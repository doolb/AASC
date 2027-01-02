/* 聊天模型三档快选：两端共用展示和交互，服务端配置始终为权威值。 */
(function exposeChatModelTierPicker(root) {
    'use strict';
    const LABELS = Object.freeze({ mini: '轻量', flash: '普通', pro: '专业' });

    function create({ host, prefix, send, onOpen }) {
        if (!host || typeof send !== 'function') return null;
        const isDisplay = prefix === 'display';
        const button = document.createElement('button');
        button.id = `${prefix}ChatModelTierToggle`;
        button.type = 'button';
        button.className = isDisplay ? 'display-stage-button' : 'floating-control-toggle control-chat-model-tier-toggle';
        button.textContent = '模型';
        button.setAttribute('aria-controls', `${prefix}ChatModelTierPanel`);
        button.setAttribute('aria-expanded', 'false');
        const panel = document.createElement('section');
        panel.id = `${prefix}ChatModelTierPanel`;
        panel.className = isDisplay
            ? 'display-mmd-lighting-panel chat-model-tier-panel'
            : 'control-chat-model-tier-panel chat-model-tier-panel';
        panel.setAttribute('aria-label', '聊天模型选择');
        panel.hidden = true;
        panel.innerHTML = `<div class="chat-model-tier-header"><strong>聊天模型</strong><button type="button" data-close aria-label="关闭模型面板">×</button></div>
            <p class="chat-model-tier-scope">两端共享；只影响后续普通 LLM 聊天。</p>
            <label>当前 Provider<select data-provider disabled></select></label>
            <label data-local hidden>本地模型<select data-local-model></select></label>
            <label class="chat-sub-ai-toggle" data-performance-row hidden><input type="checkbox" data-performance disabled> 显示推理性能</label>
            <label class="chat-sub-ai-toggle"><input type="checkbox" data-sub-ai-prompt disabled> 启用 SubAI 提示词注入</label>
            <p class="chat-model-tier-scope">添加生图、生视频和动作指令。本地默认关闭。</p>
            <p class="chat-model-tier-current" data-current-model></p>
            <div class="chat-model-tier-levels" role="group" aria-label="模型档位"></div>
            <button type="button" class="chat-model-tier-login" data-login disabled>外部登录</button>
            <p data-connection class="chat-model-tier-scope" hidden></p>
            <hr><strong>生图模型</strong><label>Provider<select data-image-provider></select></label>
            <label>模型<select data-image-model></select></label><p data-image-note class="chat-model-tier-scope"></p>
            <hr><strong>生视频模型</strong><label>Provider<select data-video-provider></select></label>
            <label>模型<select data-video-model></select></label><p data-video-note class="chat-model-tier-scope"></p>
            <hr><strong>动作 SubAI</strong><label><input type="checkbox" data-motion-enabled>缺库时生成动作</label>
            <label>Provider<select data-motion-provider></select></label><label>模型<select data-motion-model></select></label>
            <p class="chat-model-tier-scope">完整播放成功后保存候选版本，在动作面板中采用。</p><p data-motion-status role="status"></p>
            <p class="chat-model-tier-status" data-status role="status"></p>`;
        host.append(button, panel);

        const providerSelect = panel.querySelector('[data-provider]');
        const imageProvider = panel.querySelector('[data-image-provider]');
        const imageModel = panel.querySelector('[data-image-model]');
        const videoProvider=panel.querySelector('[data-video-provider]');
        const videoModel=panel.querySelector('[data-video-model]');
        const motionProvider = panel.querySelector('[data-motion-provider]');
        const motionModel = panel.querySelector('[data-motion-model]');
        const performanceRow = panel.querySelector('[data-performance-row]');
        const performanceToggle = panel.querySelector('[data-performance]');
        const promptEnabled = panel.querySelector('[data-sub-ai-prompt]');
        const motionEnabled = panel.querySelector('[data-motion-enabled]');
        const levels = panel.querySelector('.chat-model-tier-levels');
        const currentModel = panel.querySelector('[data-current-model]');
        const status = panel.querySelector('[data-status]');
        const localRow = panel.querySelector('[data-local]');
        const localModel = panel.querySelector('[data-local-model]');
        const login = panel.querySelector('[data-login]');
        const connection = panel.querySelector('[data-connection]');
        // 未登录或未就绪只预览，不替换服务器当前正在使用的模型。
        let preview = '';
        let connected = false;
        let snapshot = null;

        function close() {
            panel.hidden = true;
            button.setAttribute('aria-expanded', 'false');
        }

        function render() {
            const imageProviders = snapshot?.imageProviders || [];
            const imageSelection = snapshot?.imageSelection || {};
            const fill = (select, items, value) => {
                select.replaceChildren();
                for (const item of [{ id: '', name: '请选择' }, ...items]) {
                    const option = document.createElement('option');
                    option.value = item.id; option.textContent = item.name; select.append(option);
                }
                select.value = value || ''; select.disabled = !connected || !snapshot;
            };
            fill(imageProvider, imageProviders, imageSelection.providerId);
            fill(imageModel, imageProviders.find(p => p.id === imageSelection.providerId)?.models || [], imageSelection.model);
            const selectedImage = imageProviders.find(p => p.id === imageSelection.providerId)?.models.find(m => m.id === imageSelection.model);
            panel.querySelector('[data-image-note]').textContent = selectedImage
                ? selectedImage.referenceLimit ? `支持最多 ${selectedImage.referenceLimit} 张参考图` : '当前模型支持文字生图'
                : '请选择生图 Provider 和模型';
            const videoProviders=snapshot?.videoProviders||[], videoSelection=snapshot?.videoSelection||{};
            fill(videoProvider,videoProviders,videoSelection.providerId);
            fill(videoModel,videoProviders.find(p=>p.id===videoSelection.providerId)?.models||[],videoSelection.model);
            panel.querySelector('[data-video-note]').textContent=videoSelection.model
                ? '用于SubAI生视频；官网可能要求积分，以账号返回为准。主AI原生视频沿用主模型。' : '请选择生视频Provider和模型';
            const motion = snapshot?.motionSelection || {}, motionProviders = snapshot?.motionProviders || [];
            const availableMotion = motionProviders.find(p => p.id === motion.providerId);
            const motionChoices = [...motionProviders];
            if (motion.providerId && !availableMotion) motionChoices.push({ id: motion.providerId, name: motion.providerId + '（不可用）' });
            const modelChoices = [...(availableMotion?.models || [])];
            if (motion.model && !modelChoices.some(m => m.id === motion.model)) modelChoices.push({ id: motion.model, name: motion.model + '（不可用）' });
            fill(motionProvider, motionChoices, motion.providerId);
            fill(motionModel, modelChoices, motion.model);
            motionEnabled.checked = motion.enabled === true;
            motionEnabled.disabled = !connected || !snapshot || !motion.model;
            const selection = snapshot?.selection || {};
            const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : [];
            const providerId = preview || selection.providerId || '';
            const local = providerId === 'local';
            const loginProviders = isDisplay ? [] : snapshot?.loginProviders || [];
            const available = providers.some(item => item.id === providerId);
            const extras = loginProviders.filter(item => !providers.some(p => p.id === item.id))
                .map(item => ({ id: item.id, name: item.name + '（未登录）' }));
            const isAgent = selection.profileMode === 'agent';
            const options = [{ id: '', name: isAgent ? 'Agent 配置' : '请选择 Provider' }, ...providers, ...extras];
            if (snapshot?.local) options.splice(1, 0, { id: 'local', name: '本地 LLM' });
            if (providerId && !options.some(provider => provider.id === providerId)) {
                options.push({ id: providerId, name: `${providerId}（当前不可用）` });
            }
            providerSelect.replaceChildren();
            for (const provider of options) {
                const option = document.createElement('option');
                option.value = provider.id;
                option.textContent = provider.name;
                providerSelect.append(option);
            }
            providerSelect.value = providerId;
            providerSelect.disabled = !connected || !snapshot || isAgent;
            // 未登录预览不是当前模型，不允许向旧 Provider 写入偏好。
            promptEnabled.disabled = !connected || isAgent || !providerId || Boolean(preview)
                || typeof snapshot?.subAiPromptEnabled !== 'boolean';
            promptEnabled.checked = !preview && Boolean(providerId) && snapshot?.subAiPromptEnabled === true;
            performanceRow.hidden = !local || isAgent;
            performanceToggle.disabled = !connected || performanceRow.hidden || Boolean(preview)
                || typeof snapshot?.localPerformanceEnabled !== 'boolean';
            performanceToggle.checked = local && snapshot?.localPerformanceEnabled === true;
            localRow.hidden = !local;
            levels.hidden = local;
            login.hidden = isDisplay || local || isAgent;
            login.disabled = !connected || login.hidden || !snapshot?.loginInstanceId ||
                !loginProviders.some(item => item.id === providerId);
            const models = snapshot?.local?.models || [];
            fill(localModel, models, selection.providerId === 'local' ? selection.modelName : '');
            localModel.disabled = !connected || isAgent || !models.length;
            connection.hidden = !snapshot?.connectionUrl || Boolean(preview) || isAgent;
            connection.textContent = connection.hidden ? '' : 'Responses · ' + snapshot.connectionUrl;
            currentModel.textContent = isAgent
                ? 'Chat2API 请求模型名：不适用（Agent 配置）'
                : selection.requestModelName
                    ? `Chat2API 请求模型名：${selection.requestModelName}`
                    : `当前配置模型名（未匹配三档）：${selection.modelName || '未配置'}`;
            if (local) {
                currentModel.textContent = models.length ? '模型 ID · ' + (localModel.value || '请选择本地模型')
                    : snapshot?.local?.running ? '暂无就绪模型，请启用设备并等待加载后重新打开面板' : '请先启动本地 LLM 网关';
            } else if (preview) currentModel.textContent = '请先完成外部登录，当前聊天配置不变';
            levels.replaceChildren();
            const tier = selection.tiersByProvider?.[providerId];
            for (const [value, label] of Object.entries(LABELS)) {
                const level = document.createElement('button');
                level.type = 'button';
                level.textContent = label;
                const selected = value === tier && Boolean(providerId);
                level.className = selected ? 'is-selected' : 'is-unselected';
                level.setAttribute('aria-pressed', String(selected));
                level.disabled = !connected || isAgent || !providerId || !providers.some(provider => provider.id === providerId);
                level.addEventListener('click', () => choose(providerId, value));
                levels.append(level);
            }
            if (!connected) status.textContent = '等待连接服务器';
            else if (!snapshot) status.textContent = '等待同步模型设置';
            else if (isAgent) status.textContent = '当前为 Agent 配置，请先切换到普通 LLM 配置';
            else if (local) status.textContent = localModel.value ? '当前使用本地 LLM 网关' : '当前聊天配置未变';
            else if (preview) status.textContent = '完成登录后自动切换';
            else if (providers.length === 0) status.textContent = '暂无已配置账号且支持三档的 Provider';
            else if (providerId && !providers.some(provider => provider.id === providerId)) status.textContent = '当前 Provider 不可用，请重新选择';
            else status.textContent = providerId
                ? `当前：${options.find(provider => provider.id === providerId)?.name || providerId} · ${tier ? LABELS[tier] : '未设置档位'}`
                : '当前模型名未匹配三档，仍沿用 LLM 配置';
        }

        function choose(providerId, tier, extra = {}) {
            if (!providerId) return;
            preview = '';
            const message = { type: 'setChatModelTierSelection', providerId, ...extra,
                ...(tier ? { tier } : {}) };
            if (!send(message)) {
                render();
                status.textContent = '连接中断，选择未保存';
                return;
            }
            render();
            status.textContent = '正在保存…';
        }

        button.addEventListener('click', () => {
            const opening = panel.hidden;
            panel.hidden = !opening;
            button.setAttribute('aria-expanded', String(opening));
            if (opening) {
                onOpen?.();
                if (connected) send({ type: 'getChatModelTierConfig' });
            }
        });
        panel.querySelector('[data-close]').addEventListener('click', close);
        performanceToggle.addEventListener('change', () => {
            if (performanceToggle.disabled) return;
            choose('local', null, { purpose: 'localPerformance', enabled: performanceToggle.checked });
        });
        promptEnabled.addEventListener('change', () => {
            if (promptEnabled.disabled) return;
            choose(snapshot.selection.providerId, null, { purpose: 'subAiPrompt', enabled: promptEnabled.checked });
        });
        providerSelect.addEventListener('change', () => {
            const id = providerSelect.value;
            preview = '';
            if (!id) return render();
            if (id === 'local' && snapshot?.local?.models?.length) {
                return choose(id, null, { model: snapshot.local.models[0].id });
            }
            if (!snapshot?.providers?.some(item => item.id === id)) {
                preview = id;
                return render();
            }
            choose(id, snapshot.selection.tiersByProvider?.[id]);
        });
        localModel.addEventListener('change', () => {
            if (localModel.value) choose('local', null, { model: localModel.value });
            else render();
        });
        async function openExternalLogin() {
            if (login.disabled || !connected) return false;
            const providerId = providerSelect.value;
            const instanceId = snapshot.loginInstanceId;
            const saved = () => {
                if (!connected) return;
                // 保存成功的选择回执本身包含最新账号状态，避免额外并发读取把旧值覆盖回来。
                if (providerId !== providerSelect.value || instanceId !== snapshot?.loginInstanceId) {
                    send({ type: 'getChatModelTierConfig' });
                    return;
                }
                choose(providerId, snapshot.selection.tiersByProvider?.[providerId], { loginInstanceId: instanceId });
            };
            try {
                if (root.NativeControl?.openChat2ApiLogin && root.Chat2APIControl) {
                    root.Chat2APIControl.setProxyAddress('', instanceId);
                    await root.Chat2APIControl.startLogin(providerId, saved);
                } else {
                    if (!root.Chat2APIRemoteLogin) throw new Error('未加载网页登录组件，请刷新控制端');
                    await root.Chat2APIRemoteLogin.open({ providerId, instanceId, onSaved: saved });
                }
                return true;
            } catch (error) {
                currentModel.textContent = error.message;
                return false;
            }
        }
        login.addEventListener('click', openExternalLogin);
        const chooseImage = (providerId, model) => {
            if (!providerId || !model) return;
            const sent = send({ type: 'setChatModelTierSelection', purpose: 'image', providerId, model });
            render(); status.textContent = sent ? '正在保存生图设置…' : '连接中断，选择未保存';
        };
        imageProvider.addEventListener('change', () => chooseImage(imageProvider.value,
            snapshot?.imageProviders?.find(p => p.id === imageProvider.value)?.models[0]?.id));
        imageModel.addEventListener('change', () => chooseImage(imageProvider.value, imageModel.value));
        const chooseVideo=(providerId,model)=>{
            if(!providerId||!model)return;
            const sent=send({type:'setChatModelTierSelection',purpose:'video',providerId,model});
            render();status.textContent=sent?'正在保存生视频设置…':'连接中断，选择未保存';
        };
        videoProvider.addEventListener('change',()=>chooseVideo(videoProvider.value,snapshot?.videoProviders?.find(p=>p.id===videoProvider.value)?.models[0]?.id));
        videoModel.addEventListener('change',()=>chooseVideo(videoProvider.value,videoModel.value));
        const chooseMotion = (providerId, model, enabled = snapshot?.motionSelection?.enabled === true) => {
            if (!providerId || !model) return;
            const sent = send({ type: 'setChatModelTierSelection', purpose: 'motion', providerId, model, enabled,
                revision: snapshot?.motionRevision });
            render(); status.textContent = sent ? '正在保存动作SubAI设置…' : '连接中断，选择未保存';
        };
        motionProvider.addEventListener('change', () => chooseMotion(motionProvider.value,
            snapshot?.motionProviders?.find(p => p.id === motionProvider.value)?.models[0]?.id));
        motionModel.addEventListener('change', () => chooseMotion(motionProvider.value, motionModel.value));
        motionEnabled.addEventListener('change', () => chooseMotion(motionProvider.value, motionModel.value, motionEnabled.checked));
        render();

        return Object.freeze({
            close,
            handleMessage(message) {
                if (message?.type === 'chatActionStatus') { panel.querySelector('[data-motion-status]').textContent = message.message || message.state; return; }
                if (message?.type !== 'chatModelTierConfig') return;
                if (message.selection?.profileMode === 'agent' || snapshot?.loginInstanceId !== message.loginInstanceId) preview = '';
                snapshot = message;
                render();
                if (message.success === false) {
                    status.textContent = message.message || '模型设置未保存';
                    if (!message.purpose) currentModel.textContent = status.textContent;
                }
            },
            setConnected(value) {
                connected = value === true;
                if (!connected) { snapshot = null; preview = ''; }
                render();
                if (connected) send({ type: 'getChatModelTierConfig' });
            },
            openExternalLogin
        });
    }

    root.ChatModelTierPicker = Object.freeze({ create });
}(window));
