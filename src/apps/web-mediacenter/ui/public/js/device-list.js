// 临时 render 刷新诊断默认关闭，保留埋点便于后续现场需要时重新开启。
const DEVICE_LIST_RENDER_REFRESH_DIAGNOSTICS_ENABLED = false;

const DeviceList = {
    list: [],
    selectionMode: 'single',
    viewMode: 'tree',
    deviceEvents: {},
    expandedNodes: new Set(['server']),
    selectedNodeId: null,
    serverInfo: { ip: '', port: 8081 },
    // 控制端只保留每个显示端最近一条 ASR 回传，避免实时结果无限累积。
    voiceInputByDisplay: new Map(),
    // 监听开关发出后等待服务端回执，避免用户误以为点击没有生效。
    voiceListeningPending: new Map(),
    // 持续监听模式与录音能力分开保存等待状态，每台设备最多一个请求。
    voiceContinuousPending: new Map(),
    voiceContinuousRequestSequence: 0,
    // 每台显示端独立保存最近一次底噪统计，避免设备列表刷新后结果丢失。
    voiceVadNoiseByDisplay: new Map(),
    voiceVadNoisePending: new Map(),
    // 控制端只保存临时录音会话和最近一次 WAV，实时 PCM 到达后立即排入播放队列。
    displayRecordingByDisplay: new Map(),
    displayRecordingPlaybackByDisplay: new Map(),
    displayRealtimePlaybackByDisplay: new Map(),
    // 每个显示端只允许一个摄像头会话；实时帧只保留最后一帧，不在控制端累积。
    displayCameraDevicesByDisplay: new Map(),
    displayCameraByDisplay: new Map(),
    // LLM 模型清单由服务端统一下发；每个显示端只保存当前选择的一项。
    llmModelManifest: { models: [] },
    // 临时诊断：统计控制端显示列表消息和完整 render 的调用频率，确认是否存在异常刷新。
    _renderDebug: {
        windowStartedAt: 0,
        counts: {},
        callers: new Set(),
        displayIds: []
    },

    _recordRenderDebug(event, displayIds = this.list.map((display) => display.id)) {
        if (!DEVICE_LIST_RENDER_REFRESH_DIAGNOSTICS_ENABLED) return;
        const now = Date.now();
        const debug = this._renderDebug;
        if (!debug.windowStartedAt) debug.windowStartedAt = now;
        debug.counts[event] = (debug.counts[event] || 0) + 1;
        debug.displayIds = Array.isArray(displayIds) ? displayIds : [];
        if (event === 'render') {
            const stack = String(new Error().stack || '').split('\n');
            debug.callers.add(stack[3]?.trim() || 'unknown');
        }
        if (now - debug.windowStartedAt < 1000) return;
        console.warn('[DeviceList] 刷新诊断', {
            counts: { ...debug.counts },
            displayIds: debug.displayIds,
            callers: Array.from(debug.callers)
        });
        debug.windowStartedAt = now;
        debug.counts = {};
        debug.callers.clear();
    },

    getDisplays() {
        return this.list || [];
    },

    setLlmModelManifest(manifest) {
        this.llmModelManifest = manifest && Array.isArray(manifest.models)
            ? manifest
            : { models: [] };
        this.render();
    },

    handleLlmStatus(data) {
        const displayId = data.displayId;
        const display = this.list.find((item) => item.id === displayId);
        if (!display) return;
        display.llm = {
            ...(display.llm || {}),
            ...data
        };
        if (display.capabilities) {
            const previousCapability = display.capabilities.llm || {};
            display.capabilities.llm = {
                ...previousCapability,
                supported: data.supported === true,
                engine: data.engine || 'mnn-llm',
                ready: data.ready === true,
                selectedModelId: data.selectedModelId || null
            };
        }
        // LLM 状态只影响模型面板，避免完整重绘设备/VAD/摄像头卡片导致下拉列表被销毁。
        this.renderLlmModelPanel();
    },

    selectLlmModel(displayId, modelId) {
        const normalizedModelId = String(modelId || '').trim();
        const display = this.list.find((item) => item.id === displayId);
        if (display?.capabilities?.llm?.enabled === false) {
            if (window.showToast) window.showToast('该显示端 LLM 能力已禁用', 'warning');
            return;
        }
        if (!normalizedModelId || !window.WebSocketManager?.ws ||
            window.WebSocketManager.ws.readyState !== WebSocket.OPEN) return;
        window.WebSocketManager.ws.send(JSON.stringify({
            type: 'llm.selectModel',
            displayId,
            modelId: normalizedModelId
        }));
        if (window.showToast) window.showToast('LLM 模型切换已排队', 'info');
    },

    renderLlmModelPanelHtml() {
        const display = this.list.find((item) => item.id === window.currentDisplayId);
        if (!display) {
            return '<div class="llm-model-card empty-list">请选择显示端</div>';
        }

        const llm = {
            ...(display.llm || {}),
            ...(display.capabilities?.llm || {})
        };
        const llmEnabled = llm.enabled !== false;
        const models = Array.isArray(this.llmModelManifest.models)
            ? this.llmModelManifest.models.filter((model) => model.enabled !== false)
            : [];
        const statusText = llm.state === 'ready'
            ? '就绪'
            : (llm.state === 'switching' || llm.state === 'downloading' || llm.state === 'loading'
                ? '切换中'
                : (llm.state === 'error' ? '错误' : '未选择'));
        if (!llmEnabled) {
            return `<div class="llm-model-card">
                <div class="llm-model-card-header">
                    <strong>${this.escapeHtml(this.getDisplayLabel(display))}</strong>
                    <span class="llm-status unsupported">LLM 已禁用</span>
                </div>
                <div class="llm-model-card-meta">当前模型：${this.escapeHtml(llm.selectedModelId || '未选择')}</div>
            </div>`;
        }
        if (llm.supported !== true) {
            return `<div class="llm-model-card">
                <div class="llm-model-card-header">
                    <strong>${this.escapeHtml(this.getDisplayLabel(display))}</strong>
                    <span class="llm-status unsupported">LLM 不可用</span>
                </div>
            </div>`;
        }
        const options = models.map((model) => {
            const id = this.escapeHtml(model.modelId || model.id || '');
            const label = this.escapeHtml(model.displayName || model.modelId || model.id || '未命名模型');
            const selected = (model.modelId || model.id) === llm.selectedModelId ? ' selected' : '';
            const disabled = model.ready === false ? ' disabled' : '';
            const suffix = model.ready === false ? '（未准备好）' : '';
            return `<option value="${id}"${selected}${disabled}>${label}${suffix}</option>`;
        }).join('');
        const displayId = this.escapeHtml(display.id);
        return `<div class="llm-model-card" onclick="event.stopPropagation()">
            <div class="llm-model-card-header">
                <strong>${this.escapeHtml(this.getDisplayLabel(display))}</strong>
            <span class="llm-status ${llm.ready === true ? 'ready' : 'pending'}">LLM ${statusText}</span>
            </div>
            <div class="llm-model-card-meta">当前模型：${this.escapeHtml(llm.selectedModelId || '未选择')}</div>
            <select class="llm-model-select" onchange="event.stopPropagation();DeviceList.selectLlmModel('${displayId}', this.value)"${models.length ? '' : ' disabled'}>
                <option value=""${llm.selectedModelId ? '' : ' selected'}>${models.length ? '选择模型' : '暂无模型'}</option>
                ${options}
            </select>
        </div>`;
    },

    renderLlmModelPanel() {
        const container = document.getElementById('llmModelPanel');
        if (!container) return;
        container.innerHTML = this.renderLlmModelPanelHtml();
    },

    setSelectionMode(mode) {
        if (mode !== 'single' && mode !== 'all' && mode !== 'adaptive') {
            return;
        }
        this.selectionMode = mode;
        try {
            localStorage.setItem('deviceListSelectionMode', mode);
        } catch (e) {
            console.warn('[DeviceList] 保存选择模式失败:', e.message);
        }
        this.render();
        if (mode === 'single' && !window.currentDisplayId && this.list.length > 0) {
            const storedId = this.getStoredSelection();
            const preferred = this.list.find((display) => display.id === storedId);
            if (preferred || !storedId) {
                this.select(preferred ? preferred.id : this.list[0].id);
            }
        }
    },

    getSelectedDisplayIds(mediaRatio) {
        switch (this.selectionMode) {
            case 'single':
                return window.currentDisplayId ? [window.currentDisplayId] : [];
            case 'all':
                return this.list.map(d => d.id);
            case 'adaptive':
                return this.getAdaptiveDisplayIds(mediaRatio);
            default:
                return [];
        }
    },

    getAdaptiveDisplayIds(mediaRatio) {
        const isLandscapeMedia = mediaRatio > 1;
        const isPortraitMedia = mediaRatio < 1;
        return this.list.filter(display => {
            const isLandscapeDisplay = this.isDisplayLandscape(display);
            if (isLandscapeMedia) {
                return isLandscapeDisplay;
            } else if (isPortraitMedia) {
                return !isLandscapeDisplay;
            } else {
                return true;
            }
        }).map(d => d.id);
    },

    isDisplayLandscape(display) {
        const { width, height } = display.canvasSize || { width: 1920, height: 1080 };
        const rotation = display.rotation || 0;
        let isLandscape = width >= height;
        if (rotation === 90 || rotation === 270) {
            isLandscape = !isLandscape;
        }
        return isLandscape;
    },

    // 显示稳定身份和连接地址，避免本机 Agent 的 127.0.0.1 与真实显示端混淆。
    getDisplayLabel(display) {
        const identity = display.id || 'unknown-display';
        const address = display.ip || 'unknown-ip';
        return identity === address ? identity : `${identity} · ${address}`;
    },

    escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (character) => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[character]));
    },

    getVoiceListeningStatus(display) {
        const pending = this.voiceListeningPending.get(display.id);
        if (pending) {
            return { className: 'pending', label: '发送中' };
        }
        const capabilities = {
            voiceRecording: true,
            ...(display.capabilities || {})
        };
        if (capabilities.voiceRecording !== true) {
            return { className: 'disabled', label: '已关闭' };
        }
        if (display.voiceSupported === false) {
            return { className: 'unsupported', label: '不可用' };
        }
        if (display.voiceListening === true) {
            return { className: 'listening', label: '监听中' };
        }
        const conversationState = display.voiceConversation?.state || display.voiceConversationState;
        if (conversationState === 'waitingWake') {
            return { className: 'waiting', label: '等待唤醒' };
        }
        return { className: 'ready', label: '已启用' };
    },

    getLatestVoiceInput(display) {
        return this.voiceInputByDisplay.get(display.id) || display.lastVoiceInput || null;
    },

    getVoiceInputMeta(latest) {
        if (!latest || latest.speaker === undefined) return '';
        const scores = Array.isArray(latest.similarityScores)
            ? latest.similarityScores
            : [latest.similarityScore];
        const scoreText = scores
            .map(score => Number(score))
            .filter(Number.isFinite)
            .map(score => score.toFixed(3))
            .join('/');
        const threshold = Number(latest.threshold);
        const thresholdText = Number.isFinite(threshold) ? threshold.toFixed(3) : '未知';
        const speakerText = latest.speaker === null ? '未识别声纹' : `声纹 ${latest.speaker}`;
        return `（${speakerText}｜相似度 ${scoreText || '未知'}｜阈值 ${thresholdText}）`;
    },

    isControlSocketOpen() {
        const socket = window.WebSocketManager?.ws;
        const openState = window.WebSocket?.OPEN ?? 1;
        return !!socket && socket.readyState === openState;
    },

    getVoiceCapabilities(display) {
        return {
            mediaRendering: true,
            voicePlayback: true,
            voiceRecording: true,
            voiceRecognition: false,
            ttsGeneration: false,
            displayText: true,
            ...(display.capabilities || {}),
            // 录音开关只转发用户启用意图，不能把模型加载中的ready=false保存成禁用推理。
            ...(display.capabilities?.nativeAudioCapture === true && display.gpuInference
                ? { voiceRecognition: display.gpuInference.enabled === true } : {})
        };
    },

    sendVoiceCapabilities(displayId, enabled) {
        const display = this.list.find((item) => item.id === displayId);
        if (!display) return false;

        const previousEnabled = this.getVoiceCapabilities(display).voiceRecording === true;
        if (!this.isControlSocketOpen()) {
            display.capabilities = {
                ...this.getVoiceCapabilities(display),
                voiceRecording: previousEnabled
            };
            this.render();
            if (window.showToast) {
                window.showToast('监听开关发送失败：控制端未连接', 'error');
            }
            return false;
        }

        const capabilities = {
            ...this.getVoiceCapabilities(display),
            voiceRecording: enabled === true
        };
        this.voiceListeningPending.set(displayId, {
            enabled: enabled === true,
            previousEnabled
        });
        display.capabilities = capabilities;
        this.render();

        try {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'updateCapabilities',
                displayId,
                capabilities
            }));
        } catch (error) {
            this.handleCapabilitiesUpdateError({
                displayId,
                message: `监听开关发送失败：${error.message}`
            });
            return false;
        }
        return true;
    },

    toggleVoiceListening(displayId, enabled) {
        const sent = this.sendVoiceCapabilities(displayId, enabled === true);
        if (sent && window.showToast) {
            window.showToast('监听开关发送中', 'info');
        }
        return sent;
    },

    clearVoiceContinuousPending(displayId) {
        const pending = this.voiceContinuousPending.get(displayId);
        if (pending) clearTimeout(pending.timer);
        this.voiceContinuousPending.delete(displayId);
    },

    refreshVoiceContinuousControls() {
        const panel = document.getElementById('voiceVadPanel');
        if (!panel?.querySelectorAll) return;
        // 只更新按钮，VAD 参数正在编辑时也不替换输入框，避免 Android 键盘丢焦点。
        for (const button of panel.querySelectorAll('[data-voice-continuous-toggle]')) {
            const display = this.list.find(item => item.id === button.dataset.displayId);
            const enabled = display?.voiceContinuousEnabled !== false;
            button.textContent = enabled ? '实时监听' : '单次监听';
            button.setAttribute('aria-pressed', String(enabled));
            button.setAttribute('aria-label', `当前${button.textContent}，点击切换为${enabled ? '单次监听' : '实时监听'}`);
            button.disabled = !display || !this.isControlSocketOpen()
                || this.voiceContinuousPending.has(button.dataset.displayId);
        }
    },

    toggleVoiceContinuous(displayId) {
        const display = this.list.find(item => item.id === displayId);
        if (!display || this.voiceContinuousPending.has(displayId)) return false;
        if (!this.isControlSocketOpen()) {
            this.refreshVoiceContinuousControls();
            window.showToast?.('监听模式发送失败：控制端未连接', 'error');
            return false;
        }
        const requestId = `control-listening-${Date.now()}-${++this.voiceContinuousRequestSequence}`;
        const timer = setTimeout(() => {
            this.clearVoiceContinuousPending(displayId);
            this.refreshVoiceContinuousControls();
            window.showToast?.('未收到监听模式保存结果，请重连确认', 'error');
        }, 10000);
        this.voiceContinuousPending.set(displayId, { requestId, timer });
        this.refreshVoiceContinuousControls();
        try {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'setDisplayVoiceListeningConfig', displayId,
                enabled: display.voiceContinuousEnabled === false, requestId
            }));
        } catch (error) {
            this.clearVoiceContinuousPending(displayId);
            this.refreshVoiceContinuousControls();
            window.showToast?.(`监听模式发送失败：${error.message}`, 'error');
            return false;
        }
        return true;
    },

    handleVoiceContinuousConfig(data) {
        const display = this.list.find(item => item.id === data?.displayId);
        if (!display || typeof data.enabled !== 'boolean') return;
        display.voiceContinuousEnabled = data.enabled;
        const pending = this.voiceContinuousPending.get(display.id);
        if (pending && data.requestId === pending.requestId) this.clearVoiceContinuousPending(display.id);
        if (data.success === false) window.showToast?.(data.message || '监听模式保存失败', 'error');
        this.refreshVoiceContinuousControls();
    },

    handleVoiceContinuousDisconnected() {
        for (const displayId of this.voiceContinuousPending.keys()) this.clearVoiceContinuousPending(displayId);
        this.refreshVoiceContinuousControls();
    },

    handleCapabilitiesUpdated(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display || !data.capabilities) return;
        const previousVoiceRecording = display.capabilities?.voiceRecording;
        display.capabilities = { ...this.getVoiceCapabilities(display), ...data.capabilities };
        if (data.capabilities.cameraCapture === false) {
            this.clearDisplayCameraState(display.id, false);
        }
        const pending = this.voiceListeningPending.get(display.id);
        if (!pending || display.capabilities.voiceRecording === pending.enabled) {
            this.voiceListeningPending.delete(display.id);
        }
        this.render();
        if (window.showToast && previousVoiceRecording !== display.capabilities.voiceRecording) {
            window.showToast(`显示端监听已${display.capabilities.voiceRecording ? '开启' : '关闭'}`, 'success');
        }
    },

    handleCapabilitiesUpdateError(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        const pending = this.voiceListeningPending.get(data?.displayId);
        if (display && pending) {
            display.capabilities = {
                ...this.getVoiceCapabilities(display),
                voiceRecording: pending.previousEnabled
            };
        }
        this.voiceListeningPending.delete(data?.displayId);
        this.render();
        if (window.showToast) {
            window.showToast(data?.message || '监听开关发送失败', 'error');
        }
    },

    handleDisplayRecordingModeChanged(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display) return;
        display.voiceRecordingMode = this.normalizeVoiceRecordingMode(data.mode);
        this.render();
    },

    handleVoiceCaptureConfigChanged(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display) return;
        display.voiceCaptureMode = this.normalizeVoiceCaptureMode(data.captureMode);
        display.voiceInputDeviceKey = this.normalizeVoiceInputDeviceKey(data.deviceKey);
        this.render();
    },

    handleAudioInputDevices(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display || !data.devices) return;
        display.capabilities = {
            ...(display.capabilities || {}),
            audioInputDevices: {
                webview: Array.isArray(data.devices.webview) ? data.devices.webview : [],
                native: Array.isArray(data.devices.native) ? data.devices.native : []
            }
        };
        this.render();
    },

    handleAudioOutputConfigChanged(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display) return;
        display.audioOutputDeviceKey = this.normalizeAudioOutputDeviceKey(data.deviceKey);
        this.render();
    },

    handleDisplayStatusBarConfigChanged(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display || typeof data.showStatusBar !== 'boolean') return;
        display.showStatusBar = data.showStatusBar;
        this.render();
    },

    handleDisplayStatusBarConfigError(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (display && typeof data.showStatusBar === 'boolean') {
            display.showStatusBar = data.showStatusBar;
            this.render();
        }
        if (window.showToast) window.showToast(data?.message || '状态栏设置失败', 'error');
    },

    handleAudioOutputDevices(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display || !Array.isArray(data.devices)) return;
        display.capabilities = {
            ...(display.capabilities || {}),
            audioOutputDevices: data.devices
        };
        this.render();
    },

    handleAudioOutputStatus(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display) return;
        display.audioOutputStatus = {
            state: data.state || 'unknown',
            requestedDeviceKey: this.normalizeAudioOutputDeviceKey(data.requestedDeviceKey),
            actualDevice: data.actualDevice || null,
            routingMode: data.routingMode || 'default',
            fallback: data.fallback === true,
            error: data.error || null,
            fallbackReason: data.fallbackReason || null
        };
        this.render();
    },

    handleVoiceCaptureStatus(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display) return;
        display.voiceCaptureStatus = {
            state: data.state || 'unknown',
            captureMode: this.normalizeVoiceCaptureMode(data.captureMode),
            requestedDeviceKey: this.normalizeVoiceInputDeviceKey(data.requestedDeviceKey),
            actualDevice: data.actualDevice || null,
            sampleRate: Number.isInteger(data.sampleRate) ? data.sampleRate : null,
            fallback: data.fallback === true,
            error: data.error || null,
            fallbackReason: data.fallbackReason || null
        };
        this.render();
    },

    normalizeVoiceCaptureMode(mode) {
        return ['webview', 'native'].includes(mode) ? mode : 'webview';
    },

    normalizeVoiceInputDeviceKey(deviceKey) {
        if (typeof deviceKey !== 'string') return 'default';
        const normalized = deviceKey.trim();
        return normalized && normalized.length <= 512 ? normalized : 'default';
    },

    normalizeAudioOutputDeviceKey(deviceKey) {
        if (typeof deviceKey !== 'string') return 'default';
        const normalized = deviceKey.trim();
        return normalized && normalized.length <= 512 ? normalized : 'default';
    },

    getVoiceCaptureMode(display) {
        return this.normalizeVoiceCaptureMode(display?.voiceCaptureMode);
    },

    getVoiceInputDeviceKey(display) {
        return this.normalizeVoiceInputDeviceKey(display?.voiceInputDeviceKey);
    },

    getVoiceInputDevices(display, captureMode) {
        const devices = display?.capabilities?.audioInputDevices?.[captureMode];
        return Array.isArray(devices) ? devices : [];
    },

    getVoiceInputDeviceLabel(device) {
        const name = String(device?.label || device?.name || '').trim();
        const typeName = String(device?.typeName || '').trim();
        if (name && typeName && !name.includes(typeName)) return `${name} · ${typeName}`;
        return name || typeName || String(device?.key || '输入设备');
    },

    getAudioOutputDeviceKey(display) {
        return this.normalizeAudioOutputDeviceKey(display?.audioOutputDeviceKey);
    },

    getAudioOutputDevices(display) {
        const devices = display?.capabilities?.audioOutputDevices;
        return Array.isArray(devices) ? devices : [];
    },

    getAudioOutputDeviceLabel(device) {
        const name = String(device?.name || '').trim();
        const typeName = String(device?.typeName || '').trim();
        if (name && typeName && !name.includes(typeName)) return `${name} · ${typeName}`;
        return name || typeName || String(device?.key || '输出设备');
    },

    getAudioOutputDeviceKeyForDisplay(display) {
        const currentKey = this.getAudioOutputDeviceKey(display);
        const devices = this.getAudioOutputDevices(display);
        if (currentKey === 'default') return currentKey;
        return devices.find((device) => device.key === currentKey || device.legacyKey === currentKey)?.key || 'default';
    },

    getVoiceCaptureDeviceKeyForMode(display, captureMode) {
        const currentKey = this.getVoiceInputDeviceKey(display);
        const devices = this.getVoiceInputDevices(display, captureMode);
        if (currentKey === 'default') return currentKey;
        return devices.find((device) => device.key === currentKey || device.legacyKey === currentKey)?.key || 'default';
    },

    setVoiceCaptureConfig(displayId, captureMode, deviceKey) {
        const display = this.list.find((item) => item.id === displayId);
        if (!display || !this.sendDisplayRecordingMessage({
            type: 'setVoiceCaptureConfig',
            displayId,
            captureMode: this.normalizeVoiceCaptureMode(captureMode),
            deviceKey: this.normalizeVoiceInputDeviceKey(deviceKey)
        })) return false;
        display.voiceCaptureMode = this.normalizeVoiceCaptureMode(captureMode);
        display.voiceInputDeviceKey = this.normalizeVoiceInputDeviceKey(deviceKey);
        this.render();
        return true;
    },

    requestAudioInputDevices(displayId) {
        return this.sendDisplayRecordingMessage({
            type: 'requestAudioInputDevices',
            displayId
        });
    },

    setAudioOutputConfig(displayId, deviceKey) {
        const display = this.list.find((item) => item.id === displayId);
        const normalizedKey = this.normalizeAudioOutputDeviceKey(deviceKey);
        if (!display || !this.sendDisplayRecordingMessage({
            type: 'setAudioOutputConfig',
            displayId,
            deviceKey: normalizedKey
        })) return false;
        display.audioOutputDeviceKey = normalizedKey;
        this.render();
        return true;
    },

    getDisplayStatusBarVisibility(display) {
        return display?.showStatusBar !== false;
    },

    setDisplayStatusBarVisibility(displayId, showStatusBar) {
        const display = this.list.find((item) => item.id === displayId);
        if (!display || typeof showStatusBar !== 'boolean') return false;
        if (!this.sendDisplayStatusBarMessage({
            type: 'setDisplayStatusBarConfig',
            displayId,
            showStatusBar
        })) return false;
        display.showStatusBar = showStatusBar;
        this.render();
        return true;
    },

    requestAudioOutputDevices(displayId) {
        return this.sendDisplayRecordingMessage({
            type: 'requestAudioOutputDevices',
            displayId
        });
    },

    normalizeVoiceRecordingMode(mode) {
        return ['asr', 'single', 'realtime'].includes(mode) ? mode : 'asr';
    },

    getVoiceRecordingMode(display) {
        return this.normalizeVoiceRecordingMode(display?.voiceRecordingMode);
    },

    getDisplayRecordingSession(displayId) {
        return this.displayRecordingByDisplay.get(displayId) || null;
    },

    getDisplayRecordingLabel(displayId) {
        const session = this.getDisplayRecordingSession(displayId);
        if (session?.state === 'started') return '录音中';
        if (session?.state === 'stopping') return '停止中';
        const playback = this.displayRecordingPlaybackByDisplay.get(displayId);
        return playback ? '已收到录音' : '';
    },

    sendDisplayRecordingMessage(message) {
        if (!this.isControlSocketOpen()) {
            if (window.showToast) window.showToast('录音操作失败：控制端未连接', 'error');
            return false;
        }
        try {
            window.WebSocketManager.ws.send(JSON.stringify(message));
            return true;
        } catch (error) {
            if (window.showToast) window.showToast(`录音操作失败：${error.message}`, 'error');
            return false;
        }
    },

    sendDisplayStatusBarMessage(message) {
        if (!this.isControlSocketOpen()) {
            if (window.showToast) window.showToast('状态栏设置失败：控制端未连接', 'error');
            return false;
        }
        try {
            window.WebSocketManager.ws.send(JSON.stringify(message));
            return true;
        } catch (error) {
            if (window.showToast) window.showToast(`状态栏设置失败：${error.message}`, 'error');
            return false;
        }
    },

    sendDisplayCameraMessage(message) {
        if (!this.isControlSocketOpen()) {
            if (window.showToast) window.showToast('摄像头操作失败：控制端未连接', 'error');
            return false;
        }
        try {
            window.WebSocketManager.ws.send(JSON.stringify(message));
            return true;
        } catch (error) {
            if (window.showToast) window.showToast(`摄像头操作失败：${error.message}`, 'error');
            return false;
        }
    },

    getDisplayCameraState(displayId) {
        return this.displayCameraByDisplay.get(displayId) || null;
    },

    getDisplayCameraDevices(displayId) {
        return this.displayCameraDevicesByDisplay.get(displayId) || [];
    },

    clearDisplayCameraState(displayId, stopSession = true) {
        // 关闭摄像头时清除设备列表、预览帧和照片缓存，并按需通知服务端停止在途会话。
        const state = this.getDisplayCameraState(displayId);
        if (stopSession && state?.requestId) {
            this.sendDisplayCameraMessage({
                type: 'stopDisplayCamera',
                displayId,
                requestId: state.requestId
            });
        }
        this.displayCameraByDisplay.delete(displayId);
        this.displayCameraDevicesByDisplay.delete(displayId);
    },

    requestDisplayCameraDevicesIfNeeded(display) {
        if (!display || display.capabilities?.cameraCapture !== true || !this.isControlSocketOpen()) return;
        const displayId = display.id;
        const state = this.getDisplayCameraState(displayId) || {};
        const devices = this.getDisplayCameraDevices(displayId);
        if (devices.length > 0 || state.listRequestId || state.autoRefreshRequested) return;
        state.autoRefreshRequested = true;
        state.cameraListLoaded = false;
        state.cameraError = null;
        this.displayCameraByDisplay.set(displayId, state);
        // 当前面板正在 render，异步发起请求避免在渲染过程中递归 render。
        setTimeout(() => {
            if (this.list.some((item) => item.id === displayId)) {
                this.requestDisplayCameraDevices(displayId);
            }
        }, 0);
    },

    requestDisplayCameraDevices(displayId) {
        const display = this.list.find((item) => item.id === displayId);
        if (display?.capabilities?.cameraCapture !== true) return false;
        const requestId = `display-camera-list-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const state = this.getDisplayCameraState(displayId) || {};
        state.listRequestId = requestId;
        state.cameraListLoaded = false;
        state.cameraError = null;
        this.displayCameraByDisplay.set(displayId, state);
        this.render();
        const sent = this.sendDisplayCameraMessage({ type: 'listDisplayCameras', displayId, requestId });
        if (!sent) {
            state.listRequestId = null;
            state.cameraError = '控制端未连接';
            this.displayCameraByDisplay.set(displayId, state);
            this.render();
        }
        return sent;
    },

    requestDisplayCamera(displayId, mode) {
        const display = this.list.find((item) => item.id === displayId);
        if (display?.capabilities?.cameraCapture !== true) {
            if (window.showToast) window.showToast('当前显示端不支持摄像头', 'error');
            return false;
        }
        const current = this.getDisplayCameraState(displayId) || {};
        if (current.mode === 'realtime' && mode === 'realtime') {
            return this.stopDisplayCamera(displayId);
        }
        if (current.requestId && current.mode === 'realtime') {
            this.sendDisplayCameraMessage({
                type: 'stopDisplayCamera',
                displayId,
                requestId: current.requestId
            });
        }
        const requestId = `display-camera-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const devices = this.getDisplayCameraDevices(displayId);
        const cameraId = current.cameraId || devices[0]?.deviceId || '';
        this.displayCameraByDisplay.set(displayId, {
            ...current,
            requestId,
            mode: mode === 'realtime' ? 'realtime' : 'single',
            state: 'requested',
            cameraId
        });
        this.render();
        const sent = this.sendDisplayCameraMessage({
            type: 'requestDisplayCamera',
            displayId,
            requestId,
            mode: mode === 'realtime' ? 'realtime' : 'single',
            cameraId
        });
        if (!sent) {
            this.displayCameraByDisplay.delete(displayId);
            this.render();
        }
        return sent;
    },

    stopDisplayCamera(displayId) {
        const state = this.getDisplayCameraState(displayId);
        if (!state?.requestId) return false;
        state.state = 'stopping';
        this.render();
        return this.sendDisplayCameraMessage({
            type: 'stopDisplayCamera',
            displayId,
            requestId: state.requestId
        });
    },

    handleDisplayCameraDevices(data) {
        const displayId = String(data?.displayId || '');
        if (!displayId) return;
        const display = this.list.find((item) => item.id === displayId);
        if (display?.capabilities?.cameraCapture !== true) return;
        const devices = Array.isArray(data.devices) ? data.devices : [];
        this.displayCameraDevicesByDisplay.set(displayId, devices);
        const state = this.getDisplayCameraState(displayId) || {};
        if (!state.cameraId || !devices.some((device) => device.deviceId === state.cameraId)) {
            state.cameraId = devices[0]?.deviceId || '';
        }
        state.listRequestId = null;
        state.cameraListLoaded = true;
        state.cameraError = null;
        this.displayCameraByDisplay.set(displayId, state);
        this.render();
    },

    handleDisplayCameraStatus(data) {
        const displayId = String(data?.displayId || '');
        const requestId = String(data?.requestId || '');
        if (!displayId || !requestId) return;
        const current = this.getDisplayCameraState(displayId);
        if (current?.requestId && current.requestId !== requestId) return;
        const isListRequest = current?.listRequestId === requestId;
        const next = { ...(current || {}), requestId, state: data.state || 'started' };
        if (data.state === 'stopped' || data.state === 'error') next.requestId = null;
        if (isListRequest && data.state === 'error') {
            next.listRequestId = null;
            next.cameraError = data.error || '无法读取摄像头';
        }
        this.displayCameraByDisplay.set(displayId, next);
        this.render();
        if (data.error && window.showToast) window.showToast(`摄像头操作失败：${data.error}`, 'error');
    },

    getCameraDataUrl(data) {
        const mimeType = data.mimeType || 'image/jpeg';
        return data.imageBase64 ? `data:${mimeType};base64,${data.imageBase64}` : '';
    },

    handleDisplayCameraFrame(data) {
        const displayId = String(data?.displayId || '');
        const display = this.list.find((item) => item.id === displayId);
        if (display?.capabilities?.cameraCapture !== true) return;
        const state = this.getDisplayCameraState(displayId);
        if (!displayId || !state || state.requestId !== data.requestId) return;
        const dataUrl = this.getCameraDataUrl(data);
        if (!dataUrl) return;
        state.previewDataUrl = dataUrl;
        const image = Array.from(document.querySelectorAll('[data-camera-preview]'))
            .find((candidate) => candidate.dataset.displayId === displayId);
        if (image) image.src = dataUrl;
    },

    handleDisplayCameraResult(data) {
        const displayId = String(data?.displayId || '');
        const display = this.list.find((item) => item.id === displayId);
        if (display?.capabilities?.cameraCapture !== true) return;
        const state = this.getDisplayCameraState(displayId);
        if (!displayId || !state || (state.requestId && state.requestId !== data.requestId)) return;
        const dataUrl = this.getCameraDataUrl(data);
        if (!dataUrl) return;
        state.photoDataUrl = dataUrl;
        state.photoMimeType = data.mimeType || 'image/jpeg';
        state.previewDataUrl = dataUrl;
        state.requestId = null;
        state.state = 'photo-ready';
        state.mode = 'single';
        this.displayCameraByDisplay.set(displayId, state);
        this.render();
    },

    sendCameraPhotoToChat(displayId) {
        const state = this.getDisplayCameraState(displayId);
        if (!state?.photoDataUrl || !window.Chat?.attachImage) return false;
        const attached = window.Chat.attachImage({
            dataUrl: state.photoDataUrl,
            mimeType: state.photoMimeType || 'image/jpeg',
            sourceDisplayId: displayId
        });
        if (attached && window.showToast) window.showToast('照片已加入聊天输入', 'success');
        return attached;
    },

    setVoiceRecordingMode(displayId, mode) {
        const display = this.list.find((item) => item.id === displayId);
        const nextMode = this.normalizeVoiceRecordingMode(mode);
        if (!display || !this.sendDisplayRecordingMessage({
            type: 'setVoiceRecordingMode',
            displayId,
            mode: nextMode
        })) return false;
        display.voiceRecordingMode = nextMode;
        this.render();
        return true;
    },

    requestDisplayRecording(displayId) {
        const display = this.list.find((item) => item.id === displayId);
        const mode = this.getVoiceRecordingMode(display);
        const capabilities = this.getVoiceCapabilities(display || {});
        if (!display || mode === 'asr' || capabilities.voiceRecording !== true) {
            if (window.showToast) window.showToast('当前显示端不支持该录音模式', 'error');
            return false;
        }
        if (this.getDisplayRecordingSession(displayId)) {
            if (window.showToast) window.showToast('该显示端已有录音任务', 'info');
            return false;
        }
        const requestId = `display-recording-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        this.displayRecordingByDisplay.set(displayId, {
            requestId,
            mode,
            state: 'requested'
        });
        this.render();
        const sent = this.sendDisplayRecordingMessage({
            type: 'requestDisplayRecording',
            displayId,
            mode,
            requestId
        });
        if (!sent) {
            this.displayRecordingByDisplay.delete(displayId);
            this.render();
        }
        return sent;
    },

    stopDisplayRecording(displayId) {
        const session = this.getDisplayRecordingSession(displayId);
        if (!session) return false;
        session.state = 'stopping';
        this.render();
        return this.sendDisplayRecordingMessage({
            type: 'stopDisplayRecording',
            displayId,
            requestId: session.requestId
        });
    },

    decodeBase64Bytes(value) {
        const binary = atob(value || '');
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
    },

    playSingleRecording(displayId) {
        const playback = this.displayRecordingPlaybackByDisplay.get(displayId);
        if (!playback?.url) return false;
        if (playback.audio) playback.audio.pause();
        const audio = new Audio(playback.url);
        playback.audio = audio;
        audio.onended = () => {
            if (playback.audio === audio) playback.audio = null;
        };
        void audio.play().catch((error) => {
            console.warn('[DeviceList] 单次录音自动播放失败:', error);
            if (window.showToast) window.showToast('浏览器阻止自动播放，请再次点击播放', 'info');
        });
        return true;
    },

    // 复用当前显示端最近一次单次录音的 WAV；注册请求只提交给现有声纹接口。
    async registerSingleRecordingVoiceprint(displayId) {
        const playback = this.displayRecordingPlaybackByDisplay.get(displayId);
        if (!playback?.blob || playback.registering) return false;
        const name = String(playback.voiceprintName || '').trim();
        if (!name) {
            playback.voiceprintStatus = '请先输入声纹名字';
            this.renderVoiceVadPanel();
            return false;
        }
        playback.registering = true;
        playback.voiceprintStatus = '正在注册声纹...';
        this.renderVoiceVadPanel();
        try {
            const service = window.VoiceprintPanel;
            if (!service?.submitRegistration) throw new Error('声纹注册服务尚未就绪');
            const result = await service.submitRegistration(name, playback.blob);
            if (this.displayRecordingPlaybackByDisplay.get(displayId) === playback) {
                playback.voiceprintStatus = result.message || '声纹注册成功';
            }
            return true;
        } catch (error) {
            if (this.displayRecordingPlaybackByDisplay.get(displayId) === playback) {
                playback.voiceprintStatus = `注册失败：${error.message}`;
            }
            return false;
        } finally {
            playback.registering = false;
            if (this.displayRecordingPlaybackByDisplay.get(displayId) === playback) {
                this.renderVoiceVadPanel();
            }
        }
    },

    handleDisplayRecordingStatus(data) {
        const displayId = String(data?.displayId || '');
        const requestId = String(data?.requestId || '');
        if (!displayId || !requestId) return;
        const current = this.getDisplayRecordingSession(displayId);
        if (current && current.requestId !== requestId) return;
        this.displayRecordingByDisplay.set(displayId, {
            ...(current || {}),
            requestId,
            mode: this.normalizeVoiceRecordingMode(data.mode),
            state: data.state || 'started'
        });
        if (data.state === 'started' && data.mode === 'realtime') {
            this.ensureRealtimePlayback(displayId);
        }
        this.render();
    },

    ensureRealtimePlayback(displayId) {
        let state = this.displayRealtimePlaybackByDisplay.get(displayId);
        if (state) return state;
        try {
            const context = new (window.AudioContext || window.webkitAudioContext)();
            state = { context, nextPlayTime: 0, finishTimer: null };
            this.displayRealtimePlaybackByDisplay.set(displayId, state);
            void context.resume().catch((error) => console.warn('[DeviceList] 实时回放启动失败:', error));
            return state;
        } catch (error) {
            console.warn('[DeviceList] 浏览器不支持实时回放:', error);
            if (window.showToast) window.showToast('当前浏览器不支持实时录音播放', 'error');
            return null;
        }
    },

    handleDisplayRecordingChunk(data) {
        const displayId = String(data?.displayId || '');
        const session = this.getDisplayRecordingSession(displayId);
        if (!displayId || !session || session.requestId !== data.requestId) return;
        const playback = this.ensureRealtimePlayback(displayId);
        if (!playback) return;
        try {
            const bytes = this.decodeBase64Bytes(data.audioData);
            const sampleCount = Math.floor(bytes.byteLength / 2);
            const buffer = playback.context.createBuffer(1, sampleCount, Number(data.sampleRate) || 16000);
            const samples = new Float32Array(sampleCount);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            for (let index = 0; index < sampleCount; index += 1) {
                samples[index] = view.getInt16(index * 2, true) / 0x8000;
            }
            buffer.copyToChannel(samples, 0);
            const source = playback.context.createBufferSource();
            source.buffer = buffer;
            source.connect(playback.context.destination);
            const startAt = Math.max(playback.nextPlayTime, playback.context.currentTime + 0.04);
            source.start(startAt);
            playback.nextPlayTime = startAt + buffer.duration;
        } catch (error) {
            console.warn('[DeviceList] 实时录音块播放失败:', error);
        }
    },

    handleDisplayRecordingResult(data) {
        const displayId = String(data?.displayId || '');
        if (!displayId) return;
        const session = this.getDisplayRecordingSession(displayId);
        if (session && data.requestId && session.requestId !== data.requestId) return;
        this.displayRecordingByDisplay.delete(displayId);
        if (data.audioData && data.mode === 'single') {
            const oldPlayback = this.displayRecordingPlaybackByDisplay.get(displayId);
            if (oldPlayback?.url) URL.revokeObjectURL(oldPlayback.url);
            const bytes = this.decodeBase64Bytes(data.audioData);
            const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
            const url = URL.createObjectURL(blob);
            this.displayRecordingPlaybackByDisplay.set(displayId, {
                url,
                audio: null,
                blob,
                voiceprintName: oldPlayback?.voiceprintName || '',
                voiceprintStatus: '',
                registering: false
            });
            this.playSingleRecording(displayId);
        }
        if (data.mode === 'realtime') {
            const playback = this.displayRealtimePlaybackByDisplay.get(displayId);
            if (playback) {
                const delay = Math.max(0, (playback.nextPlayTime - playback.context.currentTime) * 1000 + 100);
                playback.finishTimer = setTimeout(() => {
                    void playback.context.close().catch(() => {});
                    this.displayRealtimePlaybackByDisplay.delete(displayId);
                }, delay);
            }
        }
        this.render();
        if (data.error && window.showToast) {
            window.showToast(`显示端录音失败：${data.error}`, 'error');
        }
    },

    cleanupDisplayRecordingResources(displayId) {
        const playback = this.displayRecordingPlaybackByDisplay.get(displayId);
        if (playback) {
            if (playback.audio) playback.audio.pause();
            if (playback.url) URL.revokeObjectURL(playback.url);
            this.displayRecordingPlaybackByDisplay.delete(displayId);
        }
        const realtime = this.displayRealtimePlaybackByDisplay.get(displayId);
        if (realtime) {
            if (realtime.finishTimer) clearTimeout(realtime.finishTimer);
            void realtime.context.close().catch(() => {});
            this.displayRealtimePlaybackByDisplay.delete(displayId);
        }
        this.displayRecordingByDisplay.delete(displayId);
    },

    renderVoiceControlHtml(display) {
        const capabilities = { voiceRecording: true, ...(display.capabilities || {}) };
        const status = this.getVoiceListeningStatus(display);
        const latest = this.getLatestVoiceInput(display);
        const latestText = latest?.text ? this.escapeHtml(latest.text) : '暂无识别回传';
        const latestType = latest ? (latest.isFinal ? '最终' : '实时') : '';
        const latestMeta = this.escapeHtml(this.getVoiceInputMeta(latest));
        const displayId = this.escapeHtml(display.id);
        return `
            <div class="display-voice-control" data-display-id="${displayId}">
                <label class="display-voice-toggle" title="直接控制该显示端是否采集语音">
                    <input type="checkbox" data-voice-listening-toggle data-display-id="${displayId}" ${capabilities.voiceRecording ? 'checked' : ''}>
                    <span>🎙️ 监听</span>
                </label>
                <span class="display-voice-state ${status.className}">${status.label}</span>
                <span class="display-voice-latest" title="最近一次语音识别结果">最近识别${latestType ? `（${latestType}）` : ''}${latestMeta}：${latestText}</span>
            </div>
        `;
    },

    bindVoiceListeningControls(container) {
        if (!container || container.dataset.voiceControlsBound) return;
        container.dataset.voiceControlsBound = '1';
        container.addEventListener('click', (event) => {
            if (event.target.closest('.display-voice-control')) event.stopPropagation();
        });
        container.addEventListener('change', (event) => {
            const input = event.target.closest('[data-voice-listening-toggle]');
            if (input) {
                event.stopPropagation();
                this.toggleVoiceListening(input.dataset.displayId, input.checked);
                return;
            }
        });
    },

    renderVoiceVadCardHtml(display) {
        const displayId = this.escapeHtml(display.id);
        const showStatusBar = this.getDisplayStatusBarVisibility(display);
        const vadThreshold = this.getVoiceVadThreshold(display);
        const vadNoise = this.voiceVadNoiseByDisplay.get(display.id);
        const vadNoisePending = this.voiceVadNoisePending.has(display.id);
        const vadNoiseText = vadNoise?.error
            ? `检测失败：${this.escapeHtml(vadNoise.error)}`
            : vadNoise
                ? `均值 ${vadNoise.averageRms.toFixed(4)} · P95 ${vadNoise.p95Rms.toFixed(4)} · 峰值 ${vadNoise.peakRms.toFixed(4)} · 建议 ${vadNoise.recommendedThreshold.toFixed(4)}`
                : '尚未检测底噪';
        const applyButton = vadNoise && !vadNoise.error
            ? `<button type="button" class="display-vad-apply" data-vad-apply data-display-id="${displayId}">应用建议</button>`
            : '';
        const capabilities = this.getVoiceCapabilities(display);
        const recordingMode = this.getVoiceRecordingMode(display);
        const recordingSession = this.getDisplayRecordingSession(display.id);
        const recordingLabel = this.getDisplayRecordingLabel(display.id);
        const recordingPlayback = this.displayRecordingPlaybackByDisplay.get(display.id);
        const voiceprintRegistration = recordingMode === 'single' && !recordingSession && recordingPlayback?.blob
            ? `<label class="display-recording-voiceprint-name">声纹名字
                    <input type="text" data-display-recording-voiceprint-name data-display-id="${displayId}"
                        value="${this.escapeHtml(recordingPlayback.voiceprintName || '')}" placeholder="输入名字">
                </label>
                <button type="button" class="display-recording-voiceprint-register" data-display-recording-voiceprint-register
                    data-display-id="${displayId}" ${recordingPlayback.registering ? 'disabled' : ''}>${recordingPlayback.registering ? '注册中…' : '注册为声纹'}</button>
                ${recordingPlayback.voiceprintStatus ? `<span class="display-recording-state">${this.escapeHtml(recordingPlayback.voiceprintStatus)}</span>` : ''}`
            : '';
        const captureMode = this.getVoiceCaptureMode(display);
        const captureDeviceKey = this.getVoiceCaptureDeviceKeyForMode(display, captureMode);
        const captureDevices = this.getVoiceInputDevices(display, captureMode);
        const captureDeviceOptions = [
            { key: 'default', label: '系统默认' },
            ...captureDevices.filter((device) => device.key !== 'default')
                .map((device) => ({ key: device.key, label: this.getVoiceInputDeviceLabel(device) }))
        ];
        const captureStatus = display.voiceCaptureStatus;
        const captureStatusText = captureStatus?.state === 'started'
            ? `实际：${this.getVoiceInputDeviceLabel(captureStatus.actualDevice)}${captureStatus.sampleRate ? ` · ${captureStatus.sampleRate}Hz` : ''}${captureStatus.fallback ? ' · 已回退' : ''}`
            : captureStatus?.state === 'error'
                ? `失败：${captureStatus.error || '录音启动失败'}`
                : '尚未启动录音';
        const outputDeviceKey = this.getAudioOutputDeviceKeyForDisplay(display);
        const outputDevices = this.getAudioOutputDevices(display);
        const outputDeviceOptions = [
            { key: 'default', label: '系统默认' },
            ...outputDevices.filter((device) => device.key !== 'default')
                .map((device) => ({ key: device.key, label: this.getAudioOutputDeviceLabel(device) }))
        ];
        const outputStatus = display.audioOutputStatus;
        const outputStatusText = outputStatus?.state === 'applied'
            ? (outputStatus.fallback
                ? `已回退：${outputStatus.fallbackReason || '系统默认输出'}`
                : (outputStatus.actualDevice
                    ? `实际：${this.getAudioOutputDeviceLabel(outputStatus.actualDevice)}`
                    : `已应用：${outputStatus.routingMode === 'system_default' ? '系统媒体路由' : '系统默认'}`))
            : outputStatus?.state === 'error'
                ? `失败：${outputStatus.error || '输出路由失败'}`
                : '尚未设置输出路由';
        const recordingButtonText = recordingSession?.state === 'started' || recordingSession?.state === 'requested'
            ? (recordingMode === 'realtime' ? '停止实时录音' : '停止单次录音')
            : (recordingMode === 'realtime' ? '🔴 开始实时录音' : '🎙️ 单次录音并播放');
        const replayButton = this.displayRecordingPlaybackByDisplay.has(display.id)
            ? `<button type="button" class="display-recording-replay" data-display-recording-replay data-display-id="${displayId}">▶ 重播录音</button>`
            : '';
        return `
            <div class="display-vad-card" data-display-id="${displayId}">
                <div class="display-vad-card-header">
                    <div class="display-vad-card-title">${this.getDisplayLabel(display)}</div>
                    <label class="display-status-bar-toggle" title="独立控制该显示端的连接、语音与摄像头状态提示">
                        <input type="checkbox" data-display-status-bar-toggle data-display-id="${displayId}" ${showStatusBar ? 'checked' : ''}>
                        <span>显示状态栏</span>
                    </label>
                </div>
                <div class="display-vad-card-controls">
                    <span class="display-voice-mode-label">监听模式</span>
                    <button type="button" class="display-voice-mode-button" data-voice-continuous-toggle data-display-id="${displayId}"
                        aria-pressed="${display.voiceContinuousEnabled !== false}"
                        aria-label="当前${display.voiceContinuousEnabled !== false ? '实时监听，点击切换为单次监听' : '单次监听，点击切换为实时监听'}"
                        ${!this.isControlSocketOpen() || this.voiceContinuousPending.has(display.id) ? 'disabled' : ''}>${display.voiceContinuousEnabled !== false ? '实时监听' : '单次监听'}</button>
                    <label class="display-vad-threshold" title="数值越大越不容易被底噪触发">
                        VAD 阈值
                        <input type="number" min="0.001" max="0.2" step="0.001" value="${vadThreshold}" data-vad-threshold data-display-id="${displayId}">
                    </label>
                    <button type="button" class="display-vad-noise-test" data-vad-noise-test data-display-id="${displayId}" ${vadNoisePending ? 'disabled' : ''}>
                        ${vadNoisePending ? '检测中…' : '检测底噪'}
                    </button>
                    ${applyButton}
                </div>
                <div class="display-vad-noise-result" title="最近一次底噪检测结果">${vadNoiseText}</div>
                <div class="display-vad-recording-controls">
                    <label class="display-recording-mode">采集方式
                        <select data-voice-capture-mode data-display-id="${displayId}">
                            <option value="webview" ${captureMode === 'webview' ? 'selected' : ''}>WebView getUserMedia</option>
                            <option value="native" ${captureMode === 'native' ? 'selected' : ''}>Native AudioRecord</option>
                        </select>
                    </label>
                    <label class="display-recording-mode">输入设备
                        <select data-voice-input-device data-display-id="${displayId}">
                            ${captureDeviceOptions.map((device) => `<option value="${this.escapeHtml(device.key)}" ${device.key === captureDeviceKey ? 'selected' : ''}>${this.escapeHtml(device.label)}</option>`).join('')}
                        </select>
                    </label>
                    <button type="button" data-audio-input-refresh data-display-id="${displayId}">刷新麦克风</button>
                    <span class="display-recording-state">${this.escapeHtml(captureStatusText)}</span>
                    <label class="display-recording-mode">输出设备
                        <select data-audio-output-device data-display-id="${displayId}">
                            ${outputDeviceOptions.map((device) => `<option value="${this.escapeHtml(device.key)}" ${device.key === outputDeviceKey ? 'selected' : ''}>${this.escapeHtml(device.label)}</option>`).join('')}
                        </select>
                    </label>
                    <button type="button" data-audio-output-refresh data-display-id="${displayId}">刷新输出</button>
                    <span class="display-recording-state">${this.escapeHtml(outputStatusText)}</span>
                    <label class="display-recording-mode">录音模式
                        <select data-voice-recording-mode data-display-id="${displayId}">
                            <option value="asr" ${recordingMode === 'asr' ? 'selected' : ''}>普通 ASR</option>
                            <option value="single" ${recordingMode === 'single' ? 'selected' : ''}>单次录音</option>
                            <option value="realtime" ${recordingMode === 'realtime' ? 'selected' : ''}>实时录音</option>
                        </select>
                    </label>
                    ${recordingMode === 'asr' ? '' : `<button type="button" class="display-recording-btn" data-display-recording-action data-display-id="${displayId}" ${capabilities.voiceRecording !== true ? 'disabled' : ''}>${recordingButtonText}</button>`}
                    ${replayButton}
                    ${recordingLabel ? `<span class="display-recording-state">${recordingLabel}</span>` : ''}
                    ${voiceprintRegistration}
                </div>
                <div class="display-vad-hint">请保持安静约 3 秒；检测只采样 RMS，不会触发识别。</div>
            </div>
        `;
    },

    renderCameraCardHtml(display) {
        const displayId = this.escapeHtml(display.id);
        const capabilities = display.capabilities || {};
        const supported = capabilities.cameraCapture === true;
        const state = this.getDisplayCameraState(display.id) || {};
        const devices = this.getDisplayCameraDevices(display.id);
        const selectedCameraId = state.cameraId || devices[0]?.deviceId || '';
        const cameraOptions = devices.length > 0
            ? devices.map((device, index) => {
                const id = this.escapeHtml(device.deviceId || '');
                const label = this.escapeHtml(device.label || `摄像头 ${index + 1}`);
                return `<option value="${id}"${device.deviceId === selectedCameraId ? ' selected' : ''}>${label}</option>`;
            }).join('')
            : `<option value="">${state.listRequestId || (state.autoRefreshRequested && !state.cameraListLoaded)
                ? '正在自动刷新摄像头…'
                : (state.cameraError ? '读取失败，请点击刷新' : '暂无可用摄像头')}</option>`;
        const activePreview = state.previewDataUrl || '';
        const isRealtime = state.mode === 'realtime' && Boolean(state.requestId);
        const isBusy = Boolean(state.requestId) || state.state === 'stopping';
        const photoButton = state.photoDataUrl
            ? `<button type="button" class="display-camera-attach" data-camera-attach data-display-id="${displayId}">发送给 AI</button>`
            : '';
        const status = !supported
            ? '摄像头已关闭'
            : state.cameraError
            ? '摄像头列表读取失败'
            : state.listRequestId
                ? '正在刷新摄像头'
                : state.state === 'photo-ready'
                    ? '已拍照'
                    : (isRealtime ? '实时预览中' : (state.state === 'error' ? '不可用' : '空闲'));
        return `
            <div class="display-camera-card" data-display-id="${displayId}">
                <div class="display-camera-card-title">摄像头 · ${this.getDisplayLabel(display)}</div>
                <div class="display-camera-controls">
                    <select data-camera-device data-display-id="${displayId}" ${supported ? '' : 'disabled'}>${cameraOptions}</select>
                    <button type="button" data-camera-refresh data-display-id="${displayId}" ${supported && !state.listRequestId ? '' : 'disabled'}>刷新摄像头</button>
                    <button type="button" data-camera-photo data-display-id="${displayId}" ${supported && !isBusy ? '' : 'disabled'}>📷 拍照</button>
                    <button type="button" data-camera-live data-display-id="${displayId}" ${supported ? '' : 'disabled'}>${isRealtime ? '停止实时预览' : '▶ 实时预览'}</button>
                </div>
                <div class="display-camera-status">${status}</div>
                <img class="display-camera-preview" data-camera-preview data-display-id="${displayId}" src="${activePreview}" alt="摄像头预览" ${activePreview ? '' : 'hidden'}>
                <div class="display-camera-photo-actions">${photoButton}</div>
            </div>
        `;
    },

    isFocusedVoiceVadInput(panel, displayId) {
        const activeElement = document.activeElement;
        return Boolean(
            activeElement
            && typeof panel.contains === 'function'
            && panel.contains(activeElement)
            && typeof activeElement.matches === 'function'
            && activeElement.matches('[data-vad-threshold], [data-display-recording-voiceprint-name]')
            && activeElement.dataset?.displayId === displayId
        );
    },

    bindVoiceVadRefreshOnFocusout(panel) {
        if (!panel || panel.dataset.voiceVadFocusRefreshBound) return;
        panel.dataset.voiceVadFocusRefreshBound = '1';
        panel.addEventListener('focusout', () => {
            // Android WebView 在键盘收起和焦点切换时可能分两步更新 activeElement，延后一帧再判断。
            setTimeout(() => {
                if (panel.dataset.voiceVadRefreshPending !== '1') return;
                const activeElement = document.activeElement;
                const focusRemainsInPanel = activeElement
                    && typeof panel.contains === 'function'
                    && panel.contains(activeElement);
                if (focusRemainsInPanel) return;
                delete panel.dataset.voiceVadRefreshPending;
                this.renderVoiceVadPanel();
            }, 0);
        });
    },

    renderVoiceVadPanel() {
        const panel = document.getElementById('voiceVadPanel');
        if (!panel) return;
        const selectedDisplayId = window.currentDisplayId;
        const display = this.list.find((item) => item.id === selectedDisplayId);
        if (!display) {
            delete panel.dataset.voiceVadRefreshPending;
            panel.innerHTML = selectedDisplayId
                ? '<div class="empty-list">当前选中的显示端已离线</div>'
                : '<div class="empty-list">请先选择显示端</div>';
            return;
        }

        this.bindVoiceVadRefreshOnFocusout(panel);
        this.refreshVoiceContinuousControls();
        if (this.isFocusedVoiceVadInput(panel, selectedDisplayId)) {
            // 设备/语音状态刷新不能替换正在编辑的 input，否则 Android 键盘会随焦点丢失而自动关闭。
            panel.dataset.voiceVadRefreshPending = '1';
            return;
        }
        delete panel.dataset.voiceVadRefreshPending;
        panel.innerHTML = `${this.renderVoiceVadCardHtml(display)}${this.renderCameraCardHtml(display)}`;
        this.bindVoiceVadControls(panel);
        this.bindCameraControls(panel);
        this.requestDisplayCameraDevicesIfNeeded(display);
    },

    bindCameraControls(container) {
        if (!container || container.dataset.cameraControlsBound) return;
        container.dataset.cameraControlsBound = '1';
        container.addEventListener('click', (event) => {
            const refresh = event.target.closest('[data-camera-refresh]');
            if (refresh && !refresh.disabled) {
                event.stopPropagation();
                this.requestDisplayCameraDevices(refresh.dataset.displayId);
                return;
            }
            const photo = event.target.closest('[data-camera-photo]');
            if (photo && !photo.disabled) {
                event.stopPropagation();
                this.requestDisplayCamera(photo.dataset.displayId, 'single');
                return;
            }
            const live = event.target.closest('[data-camera-live]');
            if (live && !live.disabled) {
                event.stopPropagation();
                this.requestDisplayCamera(live.dataset.displayId, 'realtime');
                return;
            }
            const attach = event.target.closest('[data-camera-attach]');
            if (attach) {
                event.stopPropagation();
                this.sendCameraPhotoToChat(attach.dataset.displayId);
            }
        });
        container.addEventListener('change', (event) => {
            const select = event.target.closest('[data-camera-device]');
            if (!select) return;
            event.stopPropagation();
            const state = this.getDisplayCameraState(select.dataset.displayId) || {};
            state.cameraId = select.value;
            this.displayCameraByDisplay.set(select.dataset.displayId, state);
            if (state.requestId && state.mode === 'realtime') {
                this.stopDisplayCamera(select.dataset.displayId);
            }
        });
    },

    bindVoiceVadControls(container) {
        if (!container || container.dataset.voiceVadControlsBound) return;
        container.dataset.voiceVadControlsBound = '1';
        container.addEventListener('click', (event) => {
            const modeButton = event.target.closest('[data-voice-continuous-toggle]');
            if (modeButton) {
                event.stopPropagation();
                if (!modeButton.disabled) this.toggleVoiceContinuous(modeButton.dataset.displayId);
                return;
            }
            if (event.target.closest('.display-status-bar-toggle')) {
                event.stopPropagation();
                return;
            }
            const refreshAudio = event.target.closest('[data-audio-input-refresh]');
            if (refreshAudio && !refreshAudio.disabled) {
                event.stopPropagation();
                this.requestAudioInputDevices(refreshAudio.dataset.displayId);
                return;
            }
            const refreshOutput = event.target.closest('[data-audio-output-refresh]');
            if (refreshOutput && !refreshOutput.disabled) {
                event.stopPropagation();
                this.requestAudioOutputDevices(refreshOutput.dataset.displayId);
                return;
            }
            const applyButton = event.target.closest('[data-vad-apply]');
            if (applyButton) {
                event.stopPropagation();
                this.applyVoiceVadRecommendation(applyButton.dataset.displayId);
                return;
            }
            const noiseButton = event.target.closest('[data-vad-noise-test]');
            if (noiseButton) {
                event.stopPropagation();
                this.requestVoiceNoiseTest(noiseButton.dataset.displayId);
                return;
            }
            const recordButton = event.target.closest('[data-display-recording-action]');
            if (recordButton && !recordButton.disabled) {
                event.stopPropagation();
                const displayId = recordButton.dataset.displayId;
                if (this.getDisplayRecordingSession(displayId)) {
                    this.stopDisplayRecording(displayId);
                } else {
                    this.requestDisplayRecording(displayId);
                }
                return;
            }
            const replayButton = event.target.closest('[data-display-recording-replay]');
            if (replayButton) {
                event.stopPropagation();
                this.playSingleRecording(replayButton.dataset.displayId);
                return;
            }
            const registerButton = event.target.closest('[data-display-recording-voiceprint-register]');
            if (registerButton && !registerButton.disabled) {
                event.stopPropagation();
                void this.registerSingleRecordingVoiceprint(registerButton.dataset.displayId);
            }
        });
        container.addEventListener('input', (event) => {
            const input = event.target.closest('[data-display-recording-voiceprint-name]');
            if (!input) return;
            const playback = this.displayRecordingPlaybackByDisplay.get(input.dataset.displayId);
            if (playback) playback.voiceprintName = input.value;
        });
        container.addEventListener('change', (event) => {
            const statusBarInput = event.target.closest('[data-display-status-bar-toggle]');
            if (statusBarInput) {
                event.stopPropagation();
                const display = this.list.find((item) => item.id === statusBarInput.dataset.displayId);
                const previousValue = this.getDisplayStatusBarVisibility(display);
                if (!this.setDisplayStatusBarVisibility(statusBarInput.dataset.displayId, statusBarInput.checked)) {
                    statusBarInput.checked = previousValue;
                }
                return;
            }
            const vadInput = event.target.closest('[data-vad-threshold]');
            if (vadInput) {
                event.stopPropagation();
                this.sendVoiceVad(vadInput.dataset.displayId, vadInput.value);
                return;
            }
            const mode = event.target.closest('[data-voice-recording-mode]');
            if (mode) {
                event.stopPropagation();
                this.setVoiceRecordingMode(mode.dataset.displayId, mode.value);
                return;
            }
            const captureMode = event.target.closest('[data-voice-capture-mode]');
            if (captureMode) {
                event.stopPropagation();
                const display = this.list.find((item) => item.id === captureMode.dataset.displayId);
                const nextMode = this.normalizeVoiceCaptureMode(captureMode.value);
                this.setVoiceCaptureConfig(
                    captureMode.dataset.displayId,
                    nextMode,
                    this.getVoiceCaptureDeviceKeyForMode(display, nextMode)
                );
                return;
            }
            const inputDevice = event.target.closest('[data-voice-input-device]');
            if (inputDevice) {
                event.stopPropagation();
                const display = this.list.find((item) => item.id === inputDevice.dataset.displayId);
                this.setVoiceCaptureConfig(
                    inputDevice.dataset.displayId,
                    this.getVoiceCaptureMode(display),
                    inputDevice.value
                );
                return;
            }
            const outputDevice = event.target.closest('[data-audio-output-device]');
            if (outputDevice) {
                event.stopPropagation();
                this.setAudioOutputConfig(outputDevice.dataset.displayId, outputDevice.value);
            }
        });
    },

    handleVoiceInput(data) {
        const displayId = String(data?.displayId || '');
        if (!displayId) return;
        const text = String(data?.text || data?.fullText || '').trim();
        if (!text) return;
        const latest = {
            text,
            isFinal: data.isFinal === true,
            speaker: data.speaker,
            similarityScore: data.similarityScore,
            similarityScores: data.similarityScores,
            threshold: data.threshold,
            timestamp: Date.now()
        };
        this.voiceInputByDisplay.set(displayId, latest);
        const display = this.list.find((item) => item.id === displayId);
        if (display) {
            display.lastVoiceInput = latest;
            this.render();
        }
    },

    getVoiceVadThreshold(display) {
        const threshold = Number(display?.vadThreshold);
        if (!Number.isFinite(threshold)) return 0.01;
        return Math.min(0.2, Math.max(0.001, threshold));
    },

    sendVoiceVad(displayId, value) {
        const display = this.list.find((item) => item.id === displayId);
        if (!display || !this.isControlSocketOpen()) {
            if (window.showToast) window.showToast('VAD 阈值发送失败：控制端未连接', 'error');
            return false;
        }
        const number = Number(value);
        const threshold = Number.isFinite(number)
            ? Math.round(Math.min(0.2, Math.max(0.001, number)) * 1000000) / 1000000
            : this.getVoiceVadThreshold(display);
        display.vadThreshold = threshold;
        this.render();
        try {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'setVoiceVad',
                displayId,
                threshold
            }));
            return true;
        } catch (error) {
            if (window.showToast) window.showToast(`VAD 阈值发送失败：${error.message}`, 'error');
            return false;
        }
    },

    requestVoiceNoiseTest(displayId) {
        if (!this.isControlSocketOpen()) {
            if (window.showToast) window.showToast('底噪检测失败：控制端未连接', 'error');
            return false;
        }
        const requestId = `vad-noise-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        this.voiceVadNoisePending.set(displayId, requestId);
        try {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'detectVoiceNoise',
                displayId,
                requestId
            }));
            this.render();
            if (window.showToast) window.showToast('底噪检测开始，请保持安静约 3 秒', 'info');
            return true;
        } catch (error) {
            this.voiceVadNoisePending.delete(displayId);
            if (window.showToast) window.showToast(`底噪检测发送失败：${error.message}`, 'error');
            return false;
        }
    },

    handleVoiceVadConfig(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display || data.threshold === undefined) return;
        display.vadThreshold = this.getVoiceVadThreshold({ vadThreshold: data.threshold });
        this.render();
    },

    handleVoiceVadNoiseResult(data) {
        const displayId = String(data?.displayId || '');
        if (!displayId) return;
        this.voiceVadNoisePending.delete(displayId);
        this.voiceVadNoiseByDisplay.set(displayId, {
            averageRms: Number(data.averageRms) || 0,
            peakRms: Number(data.peakRms) || 0,
            p95Rms: Number(data.p95Rms) || 0,
            recommendedThreshold: Number(data.recommendedThreshold) || 0,
            sampleCount: Number(data.sampleCount) || 0,
            error: data.error ? String(data.error) : ''
        });
        this.render();
        if (window.showToast) {
            window.showToast(
                data.error ? `底噪检测失败：${data.error}` : '底噪检测完成，可参考建议阈值',
                data.error ? 'error' : 'success'
            );
        }
    },

    applyVoiceVadRecommendation(displayId) {
        const result = this.voiceVadNoiseByDisplay.get(displayId);
        if (!result || !Number.isFinite(result.recommendedThreshold) || result.recommendedThreshold <= 0) return false;
        return this.sendVoiceVad(displayId, result.recommendedThreshold);
    },

    updateVoiceConversationState(data) {
        const display = this.list.find((item) => item.id === data?.displayId);
        if (!display) return;
        display.voiceConversation = {
            state: data.state || 'waitingWake',
            target: data.target || null
        };
        this.render();
    },

    setViewMode(mode) {
        if (mode !== 'tree' && mode !== 'list') {
            return;
        }
        this.viewMode = mode;
        try { localStorage.setItem('deviceListViewMode', mode); } catch (e) {}
        this.render();
    },

    getStoredSelection() {
        try {
            return localStorage.getItem('selectedDisplayId');
        } catch (e) {
            return null;
        }
    },

    toggleViewMode() {
        this.setViewMode(this.viewMode === 'tree' ? 'list' : 'tree');
    },

    init() {
        this.loadDeviceEvents();

        try {
            const savedViewMode = localStorage.getItem('deviceListViewMode');
            if (savedViewMode === 'tree' || savedViewMode === 'list') {
                this.viewMode = savedViewMode;
            }

            const savedSelectionMode = localStorage.getItem('deviceListSelectionMode');
            if (savedSelectionMode === 'single' || savedSelectionMode === 'all' || savedSelectionMode === 'adaptive') {
                this.selectionMode = savedSelectionMode;
            }

            const savedExpandedNodes = localStorage.getItem('deviceListExpandedNodes');
            if (savedExpandedNodes) {
                const nodes = JSON.parse(savedExpandedNodes);
                if (Array.isArray(nodes)) {
                    this.expandedNodes = new Set(nodes);
                }
            }
        } catch (e) {}

        const modal = document.getElementById('featureModal');
        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    this.closeFeatureModal();
                }
            });
        }
    },

    setServerInfo(ip, port) {
        this.serverInfo = { ip, port };
    },

    async loadDeviceEvents() {
        try {
            const res = await fetch('/api/device-events');
            const data = await res.json();
            if (data.status === 'success') {
                this.deviceEvents = data.events || {};
            }
        } catch (err) {
            console.error('[DeviceList] 加载设备事件配置失败:', err);
        }
    },

    async saveDeviceEvent(ip, onConnect, onDisconnect) {
        try {
            const res = await fetch(`/api/device-events/${encodeURIComponent(ip)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ onConnect, onDisconnect })
            });
            const data = await res.json();
            if (data.status === 'success') {
                this.deviceEvents[ip] = data.event;
                if (window.showToast) {
                    window.showToast('事件指令已保存', 'success');
                }
            }
        } catch (err) {
            console.error('[DeviceList] 保存设备事件配置失败:', err);
            if (window.showToast) {
                window.showToast('保存失败', 'error');
            }
        }
    },

    render() {
        this._recordRenderDebug('render');
        this.renderToContainer('deviceList');
        this.renderToContainer('mediaDeviceList');
        this.renderVoiceVadPanel();
        this.renderLlmModelPanel();
        if (window.FloatingControl) {
            window.FloatingControl.updateDisplayList();
        }
        if (this.selectionMode === 'single' && !window.currentDisplayId && this.list.length > 0) {
            const storedId = this.getStoredSelection();
            const preferred = this.list.find((display) => display.id === storedId);
            if (preferred || !storedId) {
                this.select(preferred ? preferred.id : this.list[0].id);
            }
        }
    },

    renderToContainer(containerId) {
        const container = document.getElementById(containerId);
        if (!container) return;

        container.innerHTML = '';

        if (this.list.length === 0) {
            container.innerHTML = '<div class="empty-list">暂无显示端连接</div>';
            return;
        }

        const headerBar = this.renderHeaderBar();
        container.appendChild(headerBar);

        const contentEl = document.createElement('div');
        contentEl.className = 'device-list-content';
        if (this.viewMode === 'tree') {
            const tree = this.buildTree();
            contentEl.appendChild(this.renderNode(tree, 0));
        } else {
            contentEl.innerHTML = this.renderListView();
        }
        this.bindVoiceListeningControls(contentEl);
        container.appendChild(contentEl);
    },

    renderHeaderBar() {
        const bar = document.createElement('div');
        bar.className = 'device-list-header';

        const selectionBar = document.createElement('div');
        selectionBar.className = 'selection-mode-bar';

        const modes = [
            { key: 'single', label: '单选', icon: '1️⃣' },
            { key: 'all', label: '全选', icon: '🌐' },
            { key: 'adaptive', label: '自适应', icon: '🔀' }
        ];

        for (const mode of modes) {
            const btn = document.createElement('button');
            btn.className = `selection-mode-btn${this.selectionMode === mode.key ? ' active' : ''}`;
            btn.innerHTML = `<span class="selection-mode-icon">${mode.icon}</span>${mode.label}`;
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.setSelectionMode(mode.key);
            });
            selectionBar.appendChild(btn);
        }

        bar.appendChild(selectionBar);

        const viewToggle = document.createElement('button');
        viewToggle.className = 'view-toggle-btn';
        viewToggle.title = this.viewMode === 'tree' ? '切换到列表视图' : '切换到树形视图';
        viewToggle.innerHTML = this.viewMode === 'tree' ? '📋' : '🌳';
        viewToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleViewMode();
        });
        bar.appendChild(viewToggle);

        return bar;
    },

    renderListView() {
        return this.list.map(d => {
            let isActive = false;
            if (this.selectionMode === 'single') {
                isActive = d.id === window.currentDisplayId;
            } else if (this.selectionMode === 'all') {
                isActive = true;
            }

            let browserInfoHtml = '';
            if (d.browserInfo) {
                const bi = d.browserInfo;
                browserInfoHtml = `
                    <div class="browser-info">
                        <span title="${bi.userAgent}">${bi.browserName} ${bi.browserVersion}</span>
                        <span class="info-sep">|</span>
                        <span>${bi.os}</span>
                        <span class="info-sep">|</span>
                        <span>${bi.deviceType}</span>
                        <span class="info-sep">|</span>
                        <span>${bi.screenWidth}x${bi.screenHeight}</span>
                        ${bi.devicePixelRatio > 1 ? `<span class="info-sep">|</span><span>${bi.devicePixelRatio}x</span>` : ''}
                    </div>
                `;
            }

            let voiceStatusHtml = '';
            if (d.voiceSupported === true) {
                if (d.voiceListening) {
                    voiceStatusHtml = '<span class="voice-status listening" title="语音识别中">语音</span>';
                } else {
                    voiceStatusHtml = '<span class="voice-status ready" title="语音识别就绪">语音</span>';
                }
            } else if (d.voiceSupported === false) {
                voiceStatusHtml = '<span class="voice-status unsupported" title="不支持语音识别">语音</span>';
            }

            const isLandscape = this.isDisplayLandscape(d);
            const directionIndicator = `<span class="direction-indicator ${isLandscape ? 'landscape' : 'portrait'}" title="${isLandscape ? '横向' : '纵向'}">${isLandscape ? '↔' : '↕'}</span>`;

            let subDisplayIndicator = '';
            if (d.isSubDisplay) {
                subDisplayIndicator = '<span class="sub-display-indicator" title="子显示端（语音端）">🎤</span>';
            }

            let capabilityIcons = '';
            if (d.capabilities) {
                const caps = d.capabilities;
                capabilityIcons = `
                    <span class="cap-icon ${caps.mediaRendering ? 'active' : 'inactive'}" title="媒体渲染${caps.mediaRendering ? '' : '（不可用）'}">🖥️</span>
                    <span class="cap-icon ${caps.voicePlayback ? 'active' : 'inactive'}" title="语音播放${caps.voicePlayback ? '' : '（不可用）'}">🔊</span>
                    <span class="cap-icon ${caps.voiceRecording ? 'active' : 'inactive'}" title="语音录音${caps.voiceRecording ? '' : '（不可用）'}">🎙️</span>
                    <span class="cap-icon ${caps.cameraCapture ? 'active' : 'inactive'}" title="摄像头${caps.cameraCapture ? '（已启用）' : '（已关闭）'}">📷</span>
                    <span class="cap-icon ${caps.voiceRecognition ? 'active' : 'inactive'}" title="语音识别${caps.voiceRecognition ? '' : '（不可用）'}">🧠</span>
                    <span class="cap-icon ${caps.ttsGeneration ? 'active' : 'inactive'}" title="语音生成${caps.ttsGeneration ? '' : '（不可用）'}">🗣️</span>
                    <span class="cap-icon ${caps.displayText ? 'active' : 'inactive'}" title="文本显示${caps.displayText ? '' : '（不可用）'}">📝</span>
                    <span class="cap-icon ${caps.ocrAvailable ? 'active' : 'inactive'}" title="RapidOCR${caps.ocrAvailable ? '' : '（不可用）'}">🔤</span>
                    <span class="cap-icon ${caps.yolo11nAvailable ? 'active' : 'inactive'}" title="YOLO11n 目标检测${caps.yolo11nAvailable ? '' : '（不可用）'}">🎯</span>
                    <span class="cap-icon ${caps.llm?.enabled !== false && caps.llm?.supported ? 'active' : 'inactive'}" title="本地 MNN-LLM${caps.llm?.enabled === false ? '（已禁用）' : (caps.llm?.supported ? '' : '（不可用）')}">🤖</span>
                `;
            }

            return `
                <div class="display-item ${isActive ? 'active' : ''} ${d.isSubDisplay ? 'sub-display' : ''}" onclick="DeviceList.select('${d.id}')">
                    <div class="display-item-content">
                        <div class="display-item-header">
                            <span class="display-item-id">${this.getDisplayLabel(d)}${d.isSubDisplay ? ' <span class="sub-display-tag">子显示端</span>' : ''}</span>
                            <div class="display-item-actions">
                                ${subDisplayIndicator}
                                ${capabilityIcons}
                                ${directionIndicator}
                                ${voiceStatusHtml}
                                <span class="display-item-size">${d.canvasSize.width}x${d.canvasSize.height}</span>
                                ${d.browserInfo ? `<button class="info-btn" onclick="event.stopPropagation();DeviceList.showFeatureModal('${d.id}')">详情</button>` : ''}
                                <button class="info-btn" onclick="event.stopPropagation();DeviceList.showCapabilityEditor('${d.id}')" title="能力设置">⚙️</button>
                            </div>
                        </div>
                        ${browserInfoHtml}
                        ${this.renderVoiceControlHtml(d)}
                    </div>
                </div>
            `;
        }).join('');
    },

    buildTree() {
        const serverNode = {
            id: 'server',
            label: `${this.serverInfo.ip}:${this.serverInfo.port}`,
            icon: '📡',
            expanded: this.expandedNodes.has('server'),
            children: []
        };

        for (const display of this.list) {
            const eventConfig = this.deviceEvents[display.ip] || { onConnect: '', onDisconnect: '' };
            const isSubDisplay = display.isSubDisplay;
            const isSelected = window.currentDisplayId === display.id;

            const displayNode = {
                id: display.id,
                label: this.getDisplayLabel(display),
                icon: isSubDisplay ? '🎤' : '🖥️',
                status: 'online',
                selected: isSelected,
                expanded: this.expandedNodes.has(display.id),
                displayData: display,
                children: [
                    {
                        id: `${display.id}-settings`,
                        label: '画面设置',
                        icon: '⚙️',
                        type: 'settings',
                        expanded: this.expandedNodes.has(`${display.id}-settings`),
                        displayData: display,
                        children: this.buildSettingsChildren(display)
                    },
                    {
                        id: `${display.id}-events`,
                        label: '事件指令',
                        icon: '🔔',
                        type: 'events',
                        expanded: this.expandedNodes.has(`${display.id}-events`),
                        displayData: display,
                        eventConfig: eventConfig,
                        children: this.buildEventsChildren(display, eventConfig)
                    },
                    {
                        id: `${display.id}-info`,
                        label: '浏览器信息',
                        icon: 'ℹ️',
                        type: 'info',
                        expanded: this.expandedNodes.has(`${display.id}-info`),
                        displayData: display,
                        children: this.buildInfoChildren(display)
                    },
                    {
                        id: `${display.id}-capabilities`,
                        label: '设备能力',
                        icon: '⚡',
                        type: 'capabilities',
                        expanded: this.expandedNodes.has(`${display.id}-capabilities`),
                        displayData: display,
                        children: this.buildCapabilitiesChildren(display)
                    }
                ]
            };

            serverNode.children.push(displayNode);
        }

        return serverNode;
    },

    buildSettingsChildren(display) {
        const children = [];

        children.push({
            id: `${display.id}-rotation`,
            label: '旋转',
            type: 'setting-item',
            settingKey: 'rotation',
            value: display.rotation || 0,
            editable: true,
            inputType: 'select',
            options: [
                { value: 0, label: '0°' },
                { value: 90, label: '90°' },
                { value: 180, label: '180°' },
                { value: 270, label: '270°' }
            ]
        });

        children.push({
            id: `${display.id}-fit`,
            label: '填充',
            type: 'setting-item',
            settingKey: 'fit',
            value: display.fit || 'contain',
            editable: true,
            inputType: 'select',
            options: [
                { value: 'contain', label: '适应' },
                { value: 'cover', label: '铺满' },
                { value: 'dynamic', label: '动态' },
                { value: 'height', label: '高度铺满' },
                { value: 'width', label: '宽度铺满' },
                { value: 'crop', label: '裁剪' }
            ]
        });

        children.push({
            id: `${display.id}-volume`,
            label: '音量',
            type: 'setting-item',
            settingKey: 'volume',
            value: display.volume !== undefined ? display.volume : 100,
            editable: true,
            inputType: 'range',
            min: 0,
            max: 100
        });

        children.push({
            id: `${display.id}-canvasSize`,
            label: '画布',
            type: 'setting-item',
            settingKey: 'canvasSize',
            value: `${display.canvasSize?.width || 1920}x${display.canvasSize?.height || 1080}`,
            editable: false
        });

        return children;
    },

    buildEventsChildren(display, eventConfig) {
        return [
            {
                id: `${display.id}-onConnect`,
                label: '连线指令',
                type: 'event-item',
                eventKey: 'onConnect',
                value: eventConfig.onConnect || '',
                editable: true,
                inputType: 'text',
                placeholder: '设备连接时执行的指令'
            },
            {
                id: `${display.id}-onDisconnect`,
                label: '掉线指令',
                type: 'event-item',
                eventKey: 'onDisconnect',
                value: eventConfig.onDisconnect || '',
                editable: true,
                inputType: 'text',
                placeholder: '设备断开时执行的指令'
            }
        ];
    },

    buildInfoChildren(display) {
        const children = [];
        const bi = display.browserInfo;

        if (bi) {
            children.push({
                id: `${display.id}-browser`,
                label: `${bi.browserName || ''} ${bi.browserVersion || ''} | ${bi.os || ''}`,
                type: 'info-item'
            });
            children.push({
                id: `${display.id}-screen`,
                label: `${bi.screenWidth || '?'}x${bi.screenHeight || '?'}${bi.devicePixelRatio > 1 ? ` @ ${bi.devicePixelRatio}x` : ''}`,
                type: 'info-item'
            });
        } else {
            children.push({
                id: `${display.id}-noInfo`,
                label: '暂无信息',
                type: 'info-item'
            });
        }

        return children;
    },

    buildCapabilitiesChildren(display) {
        const children = [];
        const caps = display.capabilities || {
            mediaRendering: true,
            voicePlayback: true,
            voiceRecording: true,
            cameraCapture: false,
            voiceRecognition: false,
            ttsGeneration: false,
            displayText: true,
            ocrAvailable: false,
            yolo11nAvailable: false,
            llm: { enabled: true }
        };

        const capabilityDefinitions = [
            { key: 'mediaRendering', label: '媒体渲染', icon: '🖥️' },
            { key: 'voicePlayback', label: '语音播放', icon: '🔊' },
            { key: 'voiceRecording', label: '语音录音', icon: '🎙️' },
            { key: 'cameraCapture', label: '摄像头采集', icon: '📷' },
            { key: 'voiceRecognition', label: '语音识别', icon: '🧠' },
            { key: 'ttsGeneration', label: '语音生成', icon: '🗣️' },
            { key: 'displayText', label: '文本显示', icon: '📝' },
            { key: 'ocrAvailable', label: 'RapidOCR 图像文字识别', icon: '🔤', readOnly: true },
            { key: 'yolo11nAvailable', label: 'YOLO11n 目标检测', icon: '🎯', readOnly: true },
            { key: 'llm', label: '本地 LLM', icon: '🤖' }
        ];

        for (const capDef of capabilityDefinitions) {
            children.push({
                id: `${display.id}-cap-${capDef.key}`,
                label: capDef.label,
                icon: capDef.icon,
                type: 'capability-item',
                capabilityKey: capDef.key,
                value: capDef.key === 'llm'
                    ? caps.llm?.enabled !== false
                    : (caps[capDef.key] !== undefined ? caps[capDef.key] : true),
                editable: capDef.readOnly !== true,
                readOnly: capDef.readOnly === true,
                inputType: 'select',
                options: [
                    { value: true, label: '启用' },
                    { value: false, label: '禁用' }
                ]
            });
        }

        return children;
    },

    renderNode(node, depth) {
        const wrapper = document.createElement('div');
        wrapper.className = 'tree-node-wrapper';

        const nodeEl = document.createElement('div');
        nodeEl.className = 'tree-node';
        if (node.selected || node.id === this.selectedNodeId) {
            nodeEl.classList.add('selected');
        }
        nodeEl.style.paddingLeft = `${depth * 16 + 8}px`;

        const hasChildren = node.children && node.children.length > 0;

        if (hasChildren) {
            const toggle = document.createElement('span');
            toggle.className = 'tree-toggle';
            toggle.textContent = node.expanded ? '▼' : '▶';
            toggle.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleNode(node.id);
            });
            nodeEl.appendChild(toggle);
        } else {
            const spacer = document.createElement('span');
            spacer.className = 'tree-toggle-spacer';
            nodeEl.appendChild(spacer);
        }

        if (node.icon) {
            const icon = document.createElement('span');
            icon.className = 'tree-icon';
            icon.textContent = node.icon;
            nodeEl.appendChild(icon);
        }

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = node.label;
        nodeEl.appendChild(label);

        if (node.type === 'setting-item') {
            const valueEl = this.renderSettingControl(node);
            if (valueEl) {
                nodeEl.appendChild(valueEl);
            }
        }

        if (node.type === 'event-item') {
            const eventEl = this.renderEventControl(node);
            if (eventEl) {
                nodeEl.appendChild(eventEl);
            }
        }

        if (node.type === 'capability-item') {
            const capEl = this.renderCapabilityControl(node);
            if (capEl) {
                nodeEl.appendChild(capEl);
            }
        }

        if (node.status === 'online') {
            const status = document.createElement('span');
            status.className = 'tree-status online';
            status.title = '在线';
            nodeEl.appendChild(status);
        }

        if (node.type === 'info-item') {
            nodeEl.classList.add('tree-info-item');
        }

        if (node.displayData && node.type === undefined) {
            nodeEl.appendChild(this.renderVoiceControl(node.displayData));
            nodeEl.addEventListener('click', () => {
                this.select(node.id);
            });
        }

        wrapper.appendChild(nodeEl);

        if (hasChildren && node.expanded) {
            const childrenEl = document.createElement('div');
            childrenEl.className = 'tree-children';
            for (const child of node.children) {
                childrenEl.appendChild(this.renderNode(child, depth + 1));
            }
            wrapper.appendChild(childrenEl);
        }

        return wrapper;
    },

    renderVoiceControl(display) {
        const container = document.createElement('div');
        container.className = 'display-voice-control';
        container.addEventListener('click', (event) => event.stopPropagation());

        const capabilities = { voiceRecording: true, ...(display.capabilities || {}) };
        const status = this.getVoiceListeningStatus(display);
        const latest = this.getLatestVoiceInput(display);

        const label = document.createElement('label');
        label.className = 'display-voice-toggle';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = capabilities.voiceRecording === true;
        input.addEventListener('change', (event) => {
            // 监听开关属于设备列表内的独立控件，避免同时触发设备条目选择。
            event.stopPropagation();
            this.updateCapability(display.id, 'voiceRecording', event.target.checked);
        });
        const labelText = document.createElement('span');
        labelText.textContent = '🎙️ 监听';
        label.append(input, labelText);

        const state = document.createElement('span');
        state.className = `display-voice-state ${status.className}`;
        state.textContent = status.label;

        const latestText = document.createElement('span');
        latestText.className = 'display-voice-latest';
        latestText.title = '最近一次语音识别结果';
        latestText.textContent = latest?.text
            ? `最近识别（${latest.isFinal ? '最终' : '实时'}）${this.getVoiceInputMeta(latest)}：${latest.text}`
            : '最近识别：暂无识别回传';

        container.append(label, state, latestText);
        return container;
    },

    renderSettingControl(node) {
        const container = document.createElement('div');
        container.className = 'tree-setting-control';

        if (node.inputType === 'select') {
            const select = document.createElement('select');
            select.className = 'tree-setting-select';
            for (const opt of node.options) {
                const option = document.createElement('option');
                option.value = opt.value;
                option.textContent = opt.label;
                if (String(opt.value) === String(node.value)) {
                    option.selected = true;
                }
                select.appendChild(option);
            }
            select.addEventListener('change', (e) => {
                e.stopPropagation();
                const value = isNaN(e.target.value) ? e.target.value : Number(e.target.value);
                this.updateSetting(node.id.split('-').slice(0, -1).join('-'), node.settingKey, value);
            });
            select.addEventListener('click', (e) => e.stopPropagation());
            container.appendChild(select);
        } else if (node.inputType === 'range') {
            const rangeWrap = document.createElement('div');
            rangeWrap.className = 'tree-setting-range-wrap';

            const range = document.createElement('input');
            range.type = 'range';
            range.className = 'tree-setting-range';
            range.min = node.min || 0;
            range.max = node.max || 100;
            range.value = node.value;

            const valueLabel = document.createElement('span');
            valueLabel.className = 'tree-setting-range-value';
            valueLabel.textContent = `${node.value}%`;

            range.addEventListener('input', (e) => {
                e.stopPropagation();
                valueLabel.textContent = `${e.target.value}%`;
            });
            range.addEventListener('change', (e) => {
                e.stopPropagation();
                this.updateSetting(node.id.split('-').slice(0, -1).join('-'), node.settingKey, Number(e.target.value));
            });
            range.addEventListener('click', (e) => e.stopPropagation());

            rangeWrap.appendChild(range);
            rangeWrap.appendChild(valueLabel);
            container.appendChild(rangeWrap);
        }

        return container;
    },

    renderEventControl(node) {
        const container = document.createElement('div');
        container.className = 'tree-event-control';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'tree-event-input';
        input.value = node.value;
        input.placeholder = node.placeholder || '';
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('change', (e) => {
            e.stopPropagation();
        });

        const saveBtn = document.createElement('button');
        saveBtn.className = 'tree-event-save';
        saveBtn.textContent = '保存';
        saveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const displayId = node.id.replace(`-${node.eventKey}`, '');
            const display = this.list.find(d => d.id === displayId);
            if (!display) return;

            const ip = display.ip;
            const currentEvents = this.deviceEvents[ip] || { onConnect: '', onDisconnect: '' };
            currentEvents[node.eventKey] = input.value;
            this.saveDeviceEvent(ip, currentEvents.onConnect, currentEvents.onDisconnect);
        });

        container.appendChild(input);
        container.appendChild(saveBtn);

        return container;
    },

    renderCapabilityControl(node) {
        const container = document.createElement('div');
        container.className = 'tree-capability-control';

        if (node.readOnly === true) {
            const status = document.createElement('span');
            status.className = `tree-capability-status ${node.value ? 'active' : 'inactive'}`;
            status.textContent = node.value ? '已检测到' : '不可用';
            container.appendChild(status);
            return container;
        }

        const select = document.createElement('select');
        select.className = 'tree-capability-select';
        for (const opt of node.options) {
            const option = document.createElement('option');
            option.value = String(opt.value);
            option.textContent = opt.label;
            if (String(opt.value) === String(node.value)) {
                option.selected = true;
            }
            select.appendChild(option);
        }
        select.addEventListener('change', (e) => {
            e.stopPropagation();
            const value = e.target.value === 'true';
            this.updateCapability(node.id, node.capabilityKey, value);
        });
        select.addEventListener('click', (e) => e.stopPropagation());
        container.appendChild(select);

        return container;
    },

    toggleNode(nodeId) {
        if (this.expandedNodes.has(nodeId)) {
            this.expandedNodes.delete(nodeId);
        } else {
            this.expandedNodes.add(nodeId);
        }
        try { localStorage.setItem('deviceListExpandedNodes', JSON.stringify([...this.expandedNodes])); } catch (e) {}
        this.render();
    },

    select(id) {
        if (window.MediaLibrary && typeof window.MediaLibrary.clearPlaylistPanel === 'function') {
            window.MediaLibrary.clearPlaylistPanel();
        }
        if (window.Controls && typeof window.Controls.resetMmdVisibilityState === 'function') {
            // 切换显示端时先清掉旧显示端的按钮状态，等待 getState 返回新目标的权威值。
            window.Controls.resetMmdVisibilityState();
        }
        this.selectedNodeId = id;
        window.currentDisplayId = id;
        window.ControlMediaLoop?.restore(id, {});
        try {
            localStorage.setItem('selectedDisplayId', id);
        } catch (e) {
            console.warn('[DeviceList] 保存显示端选择失败:', e.message);
        }
        this.render();

        if (window.FloatingControl) {
            window.FloatingControl.setSelectedDisplay(id);
        }

        const display = this.list.find(d => d.id === id);
        if (display) {
            window.displayCanvasSize = display.canvasSize;
            if (window.Crop) {
                window.Crop.updateContainerSize();
            }
        }

        if (window.WebSocketManager && window.WebSocketManager.ws && window.WebSocketManager.ws.readyState === WebSocket.OPEN) {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'getState',
                displayId: id
            }));
        }
    },

    updateSetting(displayId, key, value) {
        if (window.WebSocketManager && window.WebSocketManager.ws && window.WebSocketManager.ws.readyState === WebSocket.OPEN) {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'control',
                displayId: displayId,
                action: key,
                value: value
            }));
        }

        const display = this.list.find(d => d.id === displayId);
        if (display) {
            if (key === 'rotation') display.rotation = value;
            else if (key === 'fit') display.fit = value;
            else if (key === 'volume') display.volume = value;
        }

        if (window.showToast) {
            window.showToast(`${key} 已更新`, 'success');
        }
    },

    updateCapability(nodeId, key, value) {
        const displayId = nodeId.replace(`-cap-${key}`, '');
        const display = this.list.find(d => d.id === displayId);
        if (!display) return;
        if (!this.isControlSocketOpen()) {
            if (window.showToast) window.showToast('能力设置失败：控制端未连接', 'error');
            return false;
        }

        const capabilities = {
            mediaRendering: true,
            voicePlayback: true,
            voiceRecording: true,
            cameraCapture: false,
            voiceRecognition: false,
            ttsGeneration: false,
            displayText: true,
            ocrAvailable: false,
            yolo11nAvailable: false,
            ...(display.capabilities || {})
        };

        if (key === 'llm') {
            capabilities.llm = {
                ...(capabilities.llm || {}),
                enabled: value === true
            };
        } else {
            capabilities[key] = value;
        }

        if (key === 'cameraCapture' && value !== true) {
            this.clearDisplayCameraState(displayId);
        }

        try {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'updateCapabilities',
                displayId,
                capabilities
            }));
        } catch (error) {
            if (window.showToast) window.showToast(`能力设置失败：${error.message}`, 'error');
            return false;
        }

        display.capabilities = capabilities;
        this.render();

        if (window.showToast) {
            const labelMap = {
                mediaRendering: '媒体渲染',
                voicePlayback: '语音播放',
                voiceRecording: '语音录音',
                cameraCapture: '摄像头采集',
                voiceRecognition: '语音识别',
                ttsGeneration: '语音生成',
                displayText: '文本显示',
                llm: '本地 LLM'
            };
            window.showToast(`${labelMap[key] || key} 已${value ? '启用' : '禁用'}`, 'success');
        }
        return true;
    },

    showFeatureModal(displayId) {
        const display = this.list.find(d => d.id === displayId);
        if (!display || !display.browserInfo) return;

        const bi = display.browserInfo;

        const browserDetail = document.getElementById('browserDetail');
        browserDetail.innerHTML = `
            <div class="browser-detail-row">
                <span class="browser-detail-label">浏览器</span>
                <span class="browser-detail-value">${bi.browserName} ${bi.browserVersion}</span>
            </div>
            <div class="browser-detail-row">
                <span class="browser-detail-label">操作系统</span>
                <span class="browser-detail-value">${bi.os}</span>
            </div>
            <div class="browser-detail-row">
                <span class="browser-detail-label">设备类型</span>
                <span class="browser-detail-value">${bi.deviceType}</span>
            </div>
            <div class="browser-detail-row">
                <span class="browser-detail-label">屏幕分辨率</span>
                <span class="browser-detail-value">${bi.screenWidth} x ${bi.screenHeight}</span>
            </div>
            <div class="browser-detail-row">
                <span class="browser-detail-label">设备像素比</span>
                <span class="browser-detail-value">${bi.devicePixelRatio}x</span>
            </div>
            <div class="browser-detail-row">
                <span class="browser-detail-label">IP 地址</span>
                <span class="browser-detail-value">${display.ip || 'unknown'}</span>
            </div>
        `;

        const featureList = document.getElementById('featureList');
        var features = [];
        if (bi.featureSupport && bi.featureSupport.length > 0) {
            for (var i = 0; i < bi.featureSupport.length; i++) {
                var f = bi.featureSupport[i];
                // WebGPU 改用 detectCapabilities 的真实结果
                var supported = f.supported;
                if (f.name === 'WebGPU') {
                    supported = !!(display.capabilities && display.capabilities.webgpu);
                }
                features.push({ name: f.name, note: f.note, supported: supported });
            }
        }
        // 如果 capabilities 有 webgpu 字段但 featureSupport 没有，补充一条
        if (display.capabilities && display.capabilities.webgpu !== undefined) {
            var hasWebgpuInFs = features.some(function(f) { return f.name === 'WebGPU'; });
            if (!hasWebgpuInFs) {
                features.push({ name: 'WebGPU', note: 'GPU加速计算（实时探测）', supported: !!display.capabilities.webgpu });
            }
        }
        if (features.length > 0) {
            featureList.innerHTML = features.map(function(f) { return (
                '<div class="feature-item">' +
                    '<div class="feature-name">' +
                        '<span>' + f.name + '</span>' +
                        '<span>' + f.note + '</span>' +
                    '</div>' +
                    '<span class="feature-badge ' + (f.supported ? 'supported' : 'unsupported') + '">' +
                        (f.supported ? '支持' : '不支持') +
                    '</span>' +
                '</div>'
            ); }).join('');
        } else {
            featureList.innerHTML = '<div style="text-align:center;color:#666;padding:20px;">暂无功能支持信息</div>';
        }

        document.getElementById('featureModal').classList.add('active');
    },

    closeFeatureModal() {
        document.getElementById('featureModal').classList.remove('active');
    },

    showCapabilityEditor(displayId) {
        const display = this.list.find(d => d.id === displayId);
        if (!display) return;

        const caps = display.capabilities || {
            mediaRendering: true,
            voicePlayback: true,
            voiceRecording: true,
            cameraCapture: false,
            voiceRecognition: false,
            ttsGeneration: false,
            displayText: true
        };

        const existing = document.getElementById('capabilityModal');
        if (existing) existing.remove();

        const modal = document.createElement('div');
        modal.id = 'capabilityModal';
        modal.className = 'capability-modal';
        modal.innerHTML = `
            <div class="capability-editor">
                <h3>显示端 ${display.ip || 'unknown'} 能力设置</h3>
                <div class="capability-list">
                    <label class="capability-item">
                        <input type="checkbox" ${caps.mediaRendering ? 'checked' : ''} data-cap="mediaRendering">
                        <span>🖥️ 媒体渲染</span>
                        <span class="capability-desc">能显示图片/视频</span>
                    </label>
                    <label class="capability-item">
                        <input type="checkbox" ${caps.voicePlayback ? 'checked' : ''} data-cap="voicePlayback">
                        <span>🔊 语音播放</span>
                        <span class="capability-desc">语音播放为手动路由开关，开启后可作为文本TTS播报设备</span>
                    </label>
                    <label class="capability-item">
                        <input type="checkbox" ${caps.voiceRecording ? 'checked' : ''} data-cap="voiceRecording">
                        <span>🎙️ 语音录音</span>
                        <span class="capability-desc">能录制音频</span>
                    </label>
                    <label class="capability-item">
                        <input type="checkbox" ${caps.cameraCapture ? 'checked' : ''} data-cap="cameraCapture">
                        <span>📷 摄像头采集</span>
                        <span class="capability-desc">关闭后停止拍照、预览和 AR 定位</span>
                    </label>
                    <label class="capability-item">
                        <input type="checkbox" ${caps.voiceRecognition ? 'checked' : ''} data-cap="voiceRecognition">
                        <span>🧠 语音识别</span>
                        <span class="capability-desc">能进行语音识别</span>
                    </label>
                    <label class="capability-item">
                        <input type="checkbox" ${caps.ttsGeneration ? 'checked' : ''} data-cap="ttsGeneration">
                        <span>🗣️ 语音生成</span>
                        <span class="capability-desc">能在显示端离线合成语音</span>
                    </label>
                    <label class="capability-item">
                        <input type="checkbox" ${caps.displayText ? 'checked' : ''} data-cap="displayText">
                        <span>📝 文本显示</span>
                        <span class="capability-desc">能显示文字覆盖层</span>
                    </label>
                    <label class="capability-item">
                        <input type="checkbox" ${caps.llm?.enabled !== false ? 'checked' : ''} data-cap="llm.enabled">
                        <span>🤖 本地 LLM</span>
                        <span class="capability-desc">允许该显示端参与本地 MNN-LLM 路由和模型切换</span>
                    </label>
                    <label class="capability-item capability-readonly">
                        <input type="checkbox" ${caps.ocrAvailable ? 'checked' : ''} data-cap="ocrAvailable" disabled>
                        <span>🔤 RapidOCR 图像文字识别</span>
                        <span class="capability-desc">正式 APK 原生能力，只读</span>
                    </label>
                    <label class="capability-item capability-readonly">
                        <input type="checkbox" ${caps.yolo11nAvailable ? 'checked' : ''} data-cap="yolo11nAvailable" disabled>
                        <span>🎯 YOLO11n 目标检测</span>
                        <span class="capability-desc">正式 APK 原生能力，只读</span>
                    </label>
                </div>
                <div data-device-gpu-settings></div>
                <div class="capability-actions">
                    <button class="capability-save-btn" onclick="DeviceList.saveCapabilities('${displayId}')">保存</button>
                    <button class="capability-cancel-btn" onclick="DeviceList.closeCapabilityEditor()">取消</button>
                </div>
            </div>
        `;

        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                this.closeCapabilityEditor();
            }
        });

        document.body.appendChild(modal);
        window.GpuInferenceSettings?.mount(display, modal.querySelector("[data-device-gpu-settings]"));
    },

    saveCapabilities(displayId) {
        if (!this.isControlSocketOpen()) {
            if (window.showToast) window.showToast('能力设置失败：控制端未连接', 'error');
            return false;
        }
        const checkboxes = document.querySelectorAll('#capabilityModal input[type="checkbox"]');
        const capabilities = {};
        checkboxes.forEach(cb => {
            if (cb.dataset.cap === 'llm.enabled') {
                capabilities.llm = { enabled: cb.checked };
                return;
            }
            capabilities[cb.dataset.cap] = cb.checked;
        });

        if (capabilities.cameraCapture === false) {
            this.clearDisplayCameraState(displayId);
        }

        try {
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'updateCapabilities',
                displayId: displayId,
                capabilities: capabilities
            }));
        } catch (error) {
            if (window.showToast) window.showToast(`能力设置失败：${error.message}`, 'error');
            return false;
        }

        this.closeCapabilityEditor();
        return true;
    },

    closeCapabilityEditor() {
        const modal = document.getElementById('capabilityModal');
        if (modal) modal.remove();
    },

    setDisplayList(list) {
        const nextList = list || [];
        this._recordRenderDebug('displayList', nextList.map((display) => display.id));
        const onlineIds = new Set(nextList.map((display) => display.id));
        for (const displayId of this.voiceContinuousPending.keys()) {
            if (!onlineIds.has(displayId)) this.clearVoiceContinuousPending(displayId);
        }
        for (const displayId of this.voiceInputByDisplay.keys()) {
            if (!onlineIds.has(displayId)) this.voiceInputByDisplay.delete(displayId);
        }
        for (const displayId of this.voiceVadNoiseByDisplay.keys()) {
            if (!onlineIds.has(displayId)) this.voiceVadNoiseByDisplay.delete(displayId);
        }
        for (const displayId of this.voiceVadNoisePending.keys()) {
            if (!onlineIds.has(displayId)) this.voiceVadNoisePending.delete(displayId);
        }
        for (const displayId of this.displayRecordingByDisplay.keys()) {
            if (!onlineIds.has(displayId)) this.cleanupDisplayRecordingResources(displayId);
        }
        for (const displayId of this.displayRecordingPlaybackByDisplay.keys()) {
            if (!onlineIds.has(displayId)) this.cleanupDisplayRecordingResources(displayId);
        }
        for (const displayId of this.displayRealtimePlaybackByDisplay.keys()) {
            if (!onlineIds.has(displayId)) this.cleanupDisplayRecordingResources(displayId);
        }
        for (const displayId of this.displayCameraByDisplay.keys()) {
            if (!onlineIds.has(displayId)) this.displayCameraByDisplay.delete(displayId);
        }
        for (const displayId of this.displayCameraDevicesByDisplay.keys()) {
            if (!onlineIds.has(displayId)) this.displayCameraDevicesByDisplay.delete(displayId);
        }
        this.list = nextList.map((display) => ({
            ...display,
            lastVoiceInput: this.voiceInputByDisplay.get(display.id) || display.lastVoiceInput || null
        }));
        const selectedStillOnline = this.list.some((display) => display.id === window.currentDisplayId);
        if (!selectedStillOnline) {
            window.currentDisplayId = null;
            this.selectedNodeId = null;
        }
        this.render();
    }
};

window.selectDisplay = DeviceList.select.bind(DeviceList);
window.showFeatureModal = DeviceList.showFeatureModal.bind(DeviceList);
window.closeFeatureModal = DeviceList.closeFeatureModal.bind(DeviceList);
window.DisplayList = DeviceList;
window.DeviceList = DeviceList;
window.DeviceTree = DeviceList;
