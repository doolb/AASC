// 控制端声纹管理面板：注册/列表/删除/配置切换
(function() {
    'use strict';
    // 用户可控的说话人名字渲染进 innerHTML 前必须 HTML 转义（防存储型 XSS）
    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }
    const panel = {
        recording: false,
        pcmCapture: null,
        recordingStream: null,
        recordingName: '',
        speakers: {},
        conversationConfirmationMode: 'off',
        voiceConversationConfig: {
            temporaryWindowSeconds: 30,
            conversationWindowSeconds: 180,
            addressedGroupMode: 'temporary',
            temporaryHistoryGroups: 10,
            temporaryContextGroups: 3
        },

        init() {
            document.getElementById('vpNameInput').addEventListener('keydown', e => {
                if (e.key === 'Enter') this.toggleRecord();
            });
            document.getElementById('vpEnabledCheck').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpMultiCheck').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpDenoiseCheck').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpPauseRecordingDuringPlaybackCheck').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpAcceptVoiceInputDuringTtsWithoutVoiceprintCheck').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpAsrResultDetailLogCheck').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpVadSilenceDurationInput').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpVadMinSpeechDurationInput').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpMultiModeSel').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpSpeakerCountSel').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpThresholdInput').addEventListener('change', () => this.saveConfig());
            document.getElementById('vpExtractionSel').addEventListener('change', () => this.saveConfig());
            document.getElementById('serverAsrEnabledCheck').addEventListener('change', () => this.saveServerVoiceConfig());
            document.getElementById('serverTtsEnabledCheck').addEventListener('change', () => this.saveServerVoiceConfig());
            this.loadConfig();
            this.loadServerVoiceConfig();
            this.loadRepairModeConfig();
            this.refreshList();
            this.bindRemoveDelegation();
            this.renderConversationConfirmationPanel();
            this.renderConversationWindowPanel();
            this.requestConversationWindowConfig();
        },

        renderConversationConfirmationPanel() {
            const panel = document.getElementById('voiceConversationConfirmationPanel');
            if (!panel) return;
            const modes = [
                { value: 'off', label: '关闭：直接发送' },
                { value: 'manual', label: '手动确认：等待30秒' },
                { value: 'auto', label: '自动确认：7秒内可取消' }
            ];
            panel.innerHTML = `
                <label class="voice-confirmation-mode">
                    确认模式
                    <select data-conversation-confirmation-mode>
                        ${modes.map(({ value, label }) => `<option value="${value}"${value === this.conversationConfirmationMode ? ' selected' : ''}>${label}</option>`).join('')}
                    </select>
                </label>
            `;
            if (!panel.dataset.bound) {
                panel.dataset.bound = '1';
                panel.addEventListener('change', (event) => {
                    const select = event.target.closest('[data-conversation-confirmation-mode]');
                    if (!select) return;
                    this.setConversationConfirmationMode(select.value);
                });
            }
        },

        setConversationConfirmationMode(mode) {
            if (!['off', 'manual', 'auto'].includes(mode)) return false;
            if (!window.WebSocketManager?.ws || window.WebSocketManager.ws.readyState !== WebSocket.OPEN) {
                if (window.showToast) window.showToast('对话确认配置发送失败：控制端未连接', 'error');
                return false;
            }
            this.conversationConfirmationMode = mode;
            this.renderConversationConfirmationPanel();
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'setConversationConfirmationConfig',
                mode
            }));
            return true;
        },

        handleConversationConfirmationConfig(data) {
            if (!['off', 'manual', 'auto'].includes(data?.mode)) return;
            this.conversationConfirmationMode = data.mode;
            this.renderConversationConfirmationPanel();
        },

        renderConversationWindowPanel() {
            const panel = document.getElementById('voiceConversationWindowPanel');
            if (!panel) return;
            const temporary = this.voiceConversationConfig.temporaryWindowSeconds;
            const conversation = this.voiceConversationConfig.conversationWindowSeconds;
            const addressedGroupMode = this.voiceConversationConfig.addressedGroupMode === 'oneShot'
                ? 'oneShot'
                : 'temporary';
            panel.innerHTML = `
                <label style="display:block;margin-top:8px;font-size:13px;">
                    角色名+内容
                    <select data-voice-conversation-mode style="margin-left:6px;padding:3px 5px;">
                        <option value="temporary"${addressedGroupMode === 'temporary' ? ' selected' : ''}>临时模式</option>
                        <option value="oneShot"${addressedGroupMode === 'oneShot' ? ' selected' : ''}>一次性群聊</option>
                    </select>
                </label>
                <label style="display:block;margin-top:8px;font-size:13px;">
                    临时对话窗口
                    <input type="number" min="1" max="3600" step="1" data-voice-conversation-window="temporary" value="${temporary}"
                        style="width:80px;padding:3px 5px;margin-left:6px;box-sizing:border-box;"> 秒
                </label>
                <label style="display:block;margin-top:8px;font-size:13px;">
                    群聊/私聊窗口
                    <input type="number" min="1" max="3600" step="1" data-voice-conversation-window="conversation" value="${conversation}"
                        style="width:80px;padding:3px 5px;margin-left:6px;box-sizing:border-box;"> 秒
                </label>
                <p style="margin-top:8px;font-size:12px;">临时聊天使用连续记录，上下文受模型预算限制。</p>
            `;
            if (panel.dataset.bound) return;
            panel.dataset.bound = '1';
            panel.addEventListener('change', (event) => {
                const mode = event.target.closest('[data-voice-conversation-mode]');
                if (mode) {
                    this.setAddressedGroupMode(mode.value);
                    return;
                }
                const input = event.target.closest('[data-voice-conversation-window]');
                if (input) {
                    this.setConversationWindowConfig(input.dataset.voiceConversationWindow, input.value);
                    return;
                }
                const groupInput = event.target.closest('[data-voice-conversation-groups]');
                if (groupInput) {
                    this.setConversationGroupConfig(groupInput.dataset.voiceConversationGroups, groupInput.value);
                }
            });
        },

        setAddressedGroupMode(mode) {
            if (!['temporary', 'oneShot'].includes(mode)) return false;
            const next = { ...this.voiceConversationConfig, addressedGroupMode: mode };
            this.voiceConversationConfig = next;
            this.renderConversationWindowPanel();
            if (!window.WebSocketManager?.ws || window.WebSocketManager.ws.readyState !== WebSocket.OPEN) {
                if (window.showToast) window.showToast('语音对话配置发送失败：控制端未连接', 'error');
                return false;
            }
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'setVoiceConversationConfig',
                ...next
            }));
            return true;
        },

        requestConversationWindowConfig() {
            if (!window.WebSocketManager?.ws || window.WebSocketManager.ws.readyState !== WebSocket.OPEN) return;
            window.WebSocketManager.ws.send(JSON.stringify({ type: 'getVoiceConversationConfig' }));
        },

        setConversationWindowConfig(kind, value) {
            if (!['temporary', 'conversation'].includes(kind)) return false;
            const seconds = Math.round(Math.min(3600, Math.max(1, Number(value))));
            if (!Number.isFinite(seconds)) return false;
            const next = { ...this.voiceConversationConfig };
            if (kind === 'temporary') next.temporaryWindowSeconds = seconds;
            if (kind === 'conversation') next.conversationWindowSeconds = seconds;
            this.voiceConversationConfig = next;
            this.renderConversationWindowPanel();
            if (!window.WebSocketManager?.ws || window.WebSocketManager.ws.readyState !== WebSocket.OPEN) {
                if (window.showToast) window.showToast('语音对话窗口配置发送失败：控制端未连接', 'error');
                return false;
            }
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'setVoiceConversationConfig',
                ...next
            }));
            return true;
        },

        setConversationGroupConfig(kind, value) {
            if (!['history', 'context'].includes(kind)) return false;
            const maximum = kind === 'history' ? 100 : 20;
            const groups = Math.round(Math.min(maximum, Math.max(1, Number(value))));
            if (!Number.isFinite(groups)) return false;
            const next = { ...this.voiceConversationConfig };
            if (kind === 'history') next.temporaryHistoryGroups = groups;
            if (kind === 'context') next.temporaryContextGroups = groups;
            this.voiceConversationConfig = next;
            this.renderConversationWindowPanel();
            if (!window.WebSocketManager?.ws || window.WebSocketManager.ws.readyState !== WebSocket.OPEN) {
                if (window.showToast) window.showToast('语音对话配置发送失败：控制端未连接', 'error');
                return false;
            }
            window.WebSocketManager.ws.send(JSON.stringify({
                type: 'setVoiceConversationConfig',
                ...next
            }));
            return true;
        },

        handleConversationWindowConfig(data) {
            const temporary = Number(data?.temporaryWindowSeconds);
            const conversation = Number(data?.conversationWindowSeconds);
            const historyGroups = Number(data?.temporaryHistoryGroups);
            const contextGroups = Number(data?.temporaryContextGroups);
            if (!Number.isFinite(temporary) || !Number.isFinite(conversation)) return;
            this.voiceConversationConfig = {
                temporaryWindowSeconds: Math.round(Math.min(3600, Math.max(1, temporary))),
                conversationWindowSeconds: Math.round(Math.min(3600, Math.max(1, conversation))),
                addressedGroupMode: data?.addressedGroupMode === 'oneShot' ? 'oneShot' : 'temporary',
                temporaryHistoryGroups: Number.isFinite(historyGroups)
                    ? Math.round(Math.min(100, Math.max(1, historyGroups)))
                    : this.voiceConversationConfig.temporaryHistoryGroups,
                temporaryContextGroups: Number.isFinite(contextGroups)
                    ? Math.round(Math.min(20, Math.max(1, contextGroups)))
                    : this.voiceConversationConfig.temporaryContextGroups
            };
            this.renderConversationWindowPanel();
        },

        // 委托点击：读取 data-name 删除（避免内联 onclick 的用户输入注入）
        bindRemoveDelegation() {
            const list = document.getElementById('vpSpeakerList');
            if (list && !list.dataset.vpBound) {
                list.dataset.vpBound = '1';
                list.addEventListener('click', (e) => {
                    const btn = e.target.closest('.vp-remove-btn');
                    if (btn) {
                        const name = btn.getAttribute('data-name');
                        if (name) this.remove(name);
                    }
                });
            }
        },

        async loadConfig() {
            try {
                const r = await fetch('/api/voiceprint/config');
                const c = await r.json();
                document.getElementById('vpEnabledCheck').checked = !!c.enabled;
                document.getElementById('vpMultiCheck').checked = !!c.multiSpeaker;
                document.getElementById('vpDenoiseCheck').checked = !!c.denoise;
                document.getElementById('vpPauseRecordingDuringPlaybackCheck').checked = c.pauseRecordingDuringPlayback !== false;
                document.getElementById('vpAcceptVoiceInputDuringTtsWithoutVoiceprintCheck').checked = c.acceptVoiceInputDuringTtsWithoutVoiceprint === true;
                document.getElementById('vpAsrResultDetailLogCheck').checked = c.asrResultDetailLog !== false;
                document.getElementById('vpVadSilenceDurationInput').value = this.normalizeVadDuration(c.vadSilenceDurationMs, 500);
                document.getElementById('vpVadMinSpeechDurationInput').value = this.normalizeVadDuration(c.vadMinSpeechDurationMs, 300);
                document.getElementById('vpMultiModeSel').value = c.multiMode || 'fast';
                document.getElementById('vpSpeakerCountSel').value = c.speakerCount || 'AUTO';
                const threshold = Number(c.threshold);
                document.getElementById('vpThresholdInput').value = Number.isFinite(threshold) ? threshold : 0.3;
                document.getElementById('vpExtractionSel').value = c.extraction || 'server';
            } catch (e) { console.warn('加载声纹配置失败:', e); }
        },

        // 控制端先做一次范围归一化，服务器仍会再次校验，避免异常输入扩散到显示端。
        normalizeVadDuration(value, fallback) {
            const number = Number(value);
            if (!Number.isFinite(number)) return fallback;
            return Math.round(Math.min(5000, Math.max(100, number)));
        },

        describeWindowsTts(status) {
            if (!status) return '';
            const labels = { disabled: '已关闭本机语音生成', external: '使用自定义 TTS 服务',
                loading: '正在加载晓晓语音模型', ready: '本机语音已就绪 · 晓晓 · Windows CPU' };
            if (status.state === 'failed') return `本机语音失败 · ${status.error}。关闭再开启可重试`;
            if (labels[status.state]) return labels[status.state];
            const action = { checking: '校验语音资源', downloading: '下载语音资源', retrying: '等待重试' }[status.state];
            const percent = status.totalBytes ? Math.floor(100 * status.completedBytes / status.totalBytes) : 0;
            return [action, `${percent}%`, status.filename, status.attempt > 1 ? `第 ${status.attempt}/3 次` : '']
                .filter(Boolean).join(' · ');
        },

        applyServerVoiceConfig(data) {
            if (!data || data.status && data.status !== 'success') return;
            const asrEnabled = data.asrEnabled !== false;
            const ttsEnabled = data.ttsEnabled !== false;
            const asrCheck = document.getElementById('serverAsrEnabledCheck');
            const ttsCheck = document.getElementById('serverTtsEnabledCheck');
            if (asrCheck) asrCheck.checked = asrEnabled;
            if (ttsCheck) ttsCheck.checked = ttsEnabled;
            const status = document.getElementById('windowsTtsStatus');
            if (status) {
                status.hidden = !data.windowsTts;
                status.textContent = this.describeWindowsTts(data.windowsTts);
            }
            window.AsrDevice?.handleServerEnabledChanged(asrEnabled);
            window.TtsDevice?.handleServerEnabledChanged(ttsEnabled);
            if (data.asrDevice) window.AsrDevice?.handleDeviceChanged(data.asrDevice);
            if (data.ttsDevice) window.TtsDevice?.handleDeviceChanged(data.ttsDevice);
        },

        async loadServerVoiceConfig() {
            try {
                const response = await fetch('/api/config/serverVoice');
                const data = await response.json();
                if (data.status !== 'success') return;
                this.applyServerVoiceConfig(data);
            } catch (e) { console.warn('加载服务器语音开关失败:', e); }
        },

        applyRepairModeConfig(data) {
            if (!data || data.status && data.status !== 'success') return;
            const roleSelect = document.getElementById('repairModeRole');
            const status = document.getElementById('repairModePasswordStatus');
            if (!roleSelect || !status) return;

            const roles = Array.isArray(data.roles) ? data.roles : [];
            roleSelect.innerHTML = roles.map((role) => {
                const safeRole = escapeHtml(role);
                const selected = role === data.role ? ' selected' : '';
                return `<option value="${safeRole}"${selected}>${safeRole}</option>`;
            }).join('');
            if (data.role && roles.includes(data.role)) roleSelect.value = data.role;
            status.textContent = data.passwordConfigured
                ? '密码已配置（不会回显密码）'
                : '未配置密码，修复模式当前停用';
        },

        async loadRepairModeConfig() {
            try {
                const response = await fetch('/api/repair-mode/config');
                const data = await response.json();
                this.applyRepairModeConfig(data);
            } catch (e) {
                console.warn('加载修复模式配置失败:', e);
                const status = document.getElementById('repairModePasswordStatus');
                if (status) status.textContent = '修复模式配置加载失败';
            }
        },

        async saveRepairModeConfig() {
            const role = document.getElementById('repairModeRole')?.value || '';
            const password = document.getElementById('repairModePassword')?.value || '';
            const clearPassword = document.getElementById('repairModeClearPassword')?.checked === true;
            const body = { role };
            if (clearPassword) {
                body.clearPassword = true;
            } else if (password.trim()) {
                body.password = password;
            }

            try {
                const response = await fetch('/api/repair-mode/config', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
                const data = await response.json();
                if (data.status !== 'success') {
                    window.showToast?.(data.message || '修复模式配置保存失败', 'error');
                    return;
                }
                const passwordInput = document.getElementById('repairModePassword');
                const clearInput = document.getElementById('repairModeClearPassword');
                if (passwordInput) passwordInput.value = '';
                if (clearInput) clearInput.checked = false;
                this.applyRepairModeConfig(data);
                window.showToast?.('修复模式配置已更新', 'success');
            } catch (e) {
                window.showToast?.('修复模式配置保存失败: ' + e.message, 'error');
            }
        },

        async saveConfig() {
            const threshold = Number(document.getElementById('vpThresholdInput').value);
            if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
                window.showToast?.('声纹相似度阈值必须是 (0,1] 的数值', 'error');
                return;
            }
            const vadSilenceDurationMs = this.normalizeVadDuration(
                document.getElementById('vpVadSilenceDurationInput').value,
                500
            );
            const vadMinSpeechDurationMs = this.normalizeVadDuration(
                document.getElementById('vpVadMinSpeechDurationInput').value,
                300
            );
            const body = {
                enabled: document.getElementById('vpEnabledCheck').checked,
                multiSpeaker: document.getElementById('vpMultiCheck').checked,
                denoise: document.getElementById('vpDenoiseCheck').checked,
                pauseRecordingDuringPlayback: document.getElementById('vpPauseRecordingDuringPlaybackCheck').checked,
                acceptVoiceInputDuringTtsWithoutVoiceprint: document.getElementById('vpAcceptVoiceInputDuringTtsWithoutVoiceprintCheck').checked,
                asrResultDetailLog: document.getElementById('vpAsrResultDetailLogCheck').checked,
                vadSilenceDurationMs,
                vadMinSpeechDurationMs,
                multiMode: document.getElementById('vpMultiModeSel').value,
                speakerCount: document.getElementById('vpSpeakerCountSel').value,
                threshold: threshold,
                extraction: document.getElementById('vpExtractionSel').value
            };
            try {
                await fetch('/api/voiceprint/config', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
            } catch (e) { console.warn('保存声纹配置失败:', e); }
        },

        async saveServerVoiceConfig() {
            const asrEnabled = document.getElementById('serverAsrEnabledCheck').checked;
            const ttsEnabled = document.getElementById('serverTtsEnabledCheck').checked;
            try {
                const response = await fetch('/api/config/serverVoice', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ asrEnabled, ttsEnabled })
                });
                const data = await response.json();
                if (data.status !== 'success') {
                    window.showToast?.(data.message || '服务器语音开关保存失败', 'error');
                    return;
                }
                this.applyServerVoiceConfig(data);
                window.showToast?.('服务器语音开关已更新', 'success');
            } catch (e) {
                window.showToast?.('服务器语音开关保存失败: ' + e.message, 'error');
            }
        },

        async toggleRecord() {
            if (this.recording) { this.stopRecord(); return; }
            const name = document.getElementById('vpNameInput').value.trim();
            if (!name) {
                document.getElementById('vpRecordStatus').textContent = '请先输入名字';
                return;
            }
            let stream = null;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: false,
                        noiseSuppression: false,
                        sampleRate: 16000
                    }
                });
                this.recordingStream = stream;
                this.pcmCapture = new PcmAudioCapture().start(stream);
                this.recordingName = name;
                this.recording = true;
                document.getElementById('vpRecordBtn').textContent = '录音中...点击停止';
                document.getElementById('vpStopBtn').style.display = '';
                document.getElementById('vpRecordStatus').textContent = '正在录音，请说出要注册的声音';
                stream.getTracks().forEach(t => t.addEventListener('ended', () => {
                    if (this.recording) this.stopRecord();
                }));
            } catch (e) {
                if (this.pcmCapture) {
                    this.pcmCapture.stop();
                    this.pcmCapture = null;
                }
                if (stream) stream.getTracks().forEach(track => track.stop());
                document.getElementById('vpRecordStatus').textContent = '录音失败: ' + e.message;
            }
        },

        stopRecord() {
            if (!this.recording) return;
            this.recording = false;
            const wav = this.pcmCapture ? this.pcmCapture.stopWav() : null;
            this.pcmCapture = null;
            if (this.recordingStream) {
                this.recordingStream.getTracks().forEach(track => track.stop());
                this.recordingStream = null;
            }
            const name = this.recordingName;
            this.recordingName = '';
            document.getElementById('vpRecordBtn').textContent = '🎤 录音注册';
            document.getElementById('vpStopBtn').style.display = 'none';
            if (wav) void this.register(name, wav);
        },

        // 控制端麦克风和显示端单次录音共用同一个声纹注册请求，提交后刷新权威列表。
        async submitRegistration(name, audioBlob) {
            const formData = new FormData();
            formData.append('name', name);
            formData.append('audio', audioBlob, 'voiceprint.wav');
            const response = await fetch('/api/voiceprint/register', { method: 'POST', body: formData });
            const data = await response.json();
            if (!response.ok || data.status !== 'success') {
                throw new Error(data.message || `HTTP ${response.status}`);
            }
            await this.refreshList();
            return data;
        },

        async register(name, audioBlob) {
            document.getElementById('vpRecordStatus').textContent = '正在注册...';
            try {
                const data = await this.submitRegistration(name, audioBlob);
                document.getElementById('vpRecordStatus').textContent = data.message || '注册成功';
            } catch (e) {
                document.getElementById('vpRecordStatus').textContent = '注册失败: ' + e.message;
            }
        },

        async refreshList() {
            try {
                const r = await fetch('/api/voiceprint/db');
                const db = await r.json();
                this.speakers = db.speakers || {};
                const list = document.getElementById('vpSpeakerList');
                const names = Object.keys(this.speakers);
                if (names.length === 0) {
                    list.innerHTML = '<span style="font-size:12px;color:rgba(255,255,255,0.4);">暂无已注册声纹</span>';
                    return;
                }
                list.innerHTML = names.map(n =>
                    '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.08);">' +
                    '<span>' + escapeHtml(n) + '</span>' +
                    '<button class="control-btn vp-remove-btn" data-name="' + escapeHtml(n) + '">删除</button>' +
                    '</div>'
                ).join('');
            } catch (e) { console.warn('加载声纹列表失败:', e); }
        },

        async remove(name) {
            if (!confirm('确认删除 ' + name + ' 的声纹？')) return;
            try {
                await fetch('/api/voiceprint/remove', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name })
                });
                this.refreshList();
            } catch (e) { console.warn('删除声纹失败:', e); }
        }
    };

    window.VoiceprintPanel = panel;
    // 面板切换到 voiceprint 时初始化
    document.addEventListener('DOMContentLoaded', () => {
        const observer = new MutationObserver(() => {
            const vp = document.getElementById('panel-voiceprint');
            if (vp && vp.style.display !== 'none') {
                panel.init();
                observer.disconnect();
            }
        });
        observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['style'] });
        // 若已可见则直接初始化，并断开观察器避免再次 init 造成重复事件监听
        const vp = document.getElementById('panel-voiceprint');
        if (vp && vp.style.display !== 'none') {
            panel.init();
            observer.disconnect();
        }
    });
})();
