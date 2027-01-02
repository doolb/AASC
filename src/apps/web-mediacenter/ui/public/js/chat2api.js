(function() {
  'use strict';

  const Chat2APIControl = {
    baseUrl: 'http://127.0.0.1:8080',
    loginSession: null,
    doubaoWebViewConfig: { closeAfterSign: false },
    doubaoWebViewReady: false,
    doubaoWebViewPending: null,

    renderDoubaoWebViewConfig() {
      const input = document.getElementById('chat2apiCloseWebViewAfterSign');
      if (!input) return;
      input.checked = this.doubaoWebViewConfig.closeAfterSign;
      input.disabled = !this.doubaoWebViewReady || !!this.doubaoWebViewPending;
    },

    handleDoubaoWebViewConfig(data) {
      if (typeof data.closeAfterSign !== 'boolean') return;
      this.doubaoWebViewConfig = { closeAfterSign: data.closeAfterSign };
      this.doubaoWebViewReady = true;
      if (this.doubaoWebViewPending && this.doubaoWebViewPending.requestId === data.requestId) {
        clearTimeout(this.doubaoWebViewPending.timer);
        this.doubaoWebViewPending = null;
        this.message(data.success === false ? (data.message || '保存失败') : '签名页面开关已保存，下次获取签名时生效。', data.success === false);
      }
      this.renderDoubaoWebViewConfig();
    },

    handleDoubaoWebViewDisconnected() {
      if (this.doubaoWebViewPending) clearTimeout(this.doubaoWebViewPending.timer);
      this.doubaoWebViewPending = null;
      this.doubaoWebViewReady = false;
      this.doubaoWebViewConfig = { closeAfterSign: false };
      this.renderDoubaoWebViewConfig();
    },

    handleDoubaoWebViewConnected() {
      this.handleDoubaoWebViewDisconnected();
      window.WebSocketManager?.ws?.send(JSON.stringify({ type: 'getDoubaoWebViewConfig' }));
    },

    saveDoubaoWebViewConfig(value) {
      const ws = window.WebSocketManager?.ws;
      if (!this.doubaoWebViewReady || this.doubaoWebViewPending || !ws || ws.readyState !== WebSocket.OPEN) {
        this.renderDoubaoWebViewConfig();
        this.message('连接未就绪，请等待配置同步。', true);
        return;
      }
      const requestId = 'doubao-webview-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      const timer = setTimeout(() => {
        this.doubaoWebViewPending = null;
        this.doubaoWebViewReady = false;
        this.renderDoubaoWebViewConfig();
        this.message('配置保存等待超时，正在重新同步。', true);
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'getDoubaoWebViewConfig' }));
      }, 8000);
      this.doubaoWebViewPending = { requestId, timer };
      this.renderDoubaoWebViewConfig();
      try { ws.send(JSON.stringify({ type: 'setDoubaoWebViewConfig', requestId, closeAfterSign: value === true })); }
      catch (error) { this.handleDoubaoWebViewDisconnected(); this.message('配置发送失败，请等待重连。', true); }
    },

    escapeHtml(value) {
      return String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    },

    setProxyAddress(addressText, instanceId) {
      this.instanceId = instanceId || null;
      if (instanceId && typeof window !== 'undefined' && window.location && window.location.origin) {
        this.baseUrl = `${window.location.origin}/api/chat2api-gateway/${encodeURIComponent(instanceId)}`;
        return;
      }
      if (typeof addressText !== 'string' || !addressText.includes(':')) return;
      const match = addressText.match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);
      if (!match) return;
      const host = match[1].replace(/^\[|\]$/g, '');
      this.baseUrl = `http://${host}:${match[2]}`;
    },

    async request(path, options) {
      const response = await fetch(`${this.baseUrl}${path}`, {
        headers: { 'Content-Type': 'application/json', ...(options && options.headers ? options.headers : {}) },
        ...(options || {}),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error && body.error.message ? body.error.message : `请求失败 (${response.status})`);
      return body;
    },

    async open(addressText, instanceId) {
      this.setProxyAddress(addressText, instanceId);
      this.ensureModal();
      // 面板脚本若晚于首次WS快照加载，打开时补拉权威值，避免一直停留在禁用默认态。
      const ws = window.WebSocketManager?.ws;
      if (!this.doubaoWebViewReady && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'getDoubaoWebViewConfig' }));
      }
      document.getElementById('chat2apiModal').style.display = 'flex';
      await this.refresh();
    },

    close() {
      const modal = document.getElementById('chat2apiModal');
      if (modal) modal.style.display = 'none';
    },

    openDoubaoRuntimePage(platform) {
      const notify = text => {
        if (typeof window.showToast === 'function') window.showToast(text);
        else this.message(text, true);
      };
      if (platform !== 'android') {
        notify('此入口用于 Android 本机豆包运行页面；请确认任务已启动，桌面端请查看专用浏览器。');
        return false;
      }
      if (typeof window.NativeControl?.openDoubaoRuntimePage !== 'function') {
        notify('查看运行页面需要在新版 Offline APK 的本机控制端打开，请更新 APK。');
        return false;
      }
      // 当前WebSocket若连向远端，不应把手机自身的运行页误认为远端任务的页面。
      const wsUrl = window.WebSocketManager?.ws?.url;
      try {
        if (wsUrl && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(wsUrl).hostname)) {
          notify('请连接手机本地服务后查看运行页面。');
          return false;
        }
        if (window.NativeControl.openDoubaoRuntimePage()) return true;
        notify('当前页面未连接本机 Offline 服务，无法查看运行页面。');
      } catch (error) {
        notify(`打开运行页面失败：${error.message}`);
      }
      return false;
    },

    ensureModal() {
      if (document.getElementById('chat2apiModal')) return;
      const modal = document.createElement('div');
      modal.id = 'chat2apiModal';
      modal.className = 'chat2api-modal modal-mask';
      modal.innerHTML = '<div class="chat2api-dialog">' +
        '<div class="chat2api-header"><strong class="chat2api-title">Chat2API 账户管理</strong><span class="chat2api-header-actions"><button class="task-card-btn" id="chat2apiExportConfig">导出配置</button><button class="task-card-btn" id="chat2apiImportConfig">导入配置</button><button class="task-card-btn" id="chat2apiExportAccounts">导出账号凭证</button><button class="task-card-btn" id="chat2apiImportAccounts">导入账号凭证</button><input id="chat2apiImportFile" type="file" accept=".json,application/json" hidden><input id="chat2apiImportAccountsFile" type="file" accept=".json,application/json" hidden><button class="task-card-btn" id="chat2apiImportLegacy">导入原 Chat2API 数据</button><button class="task-card-btn" onclick="Chat2APIControl.close()">关闭</button></span></div>' +
        '<div id="chat2apiMessage" class="chat2api-message"></div>' +
        '<div id="chat2apiContent" class="chat2api-content"></div>' +
      '</div>';
      modal.addEventListener('click', (event) => { if (event.target === modal) this.close(); });
      document.body.appendChild(modal);
    },

    message(text, isError) {
      const element = document.getElementById('chat2apiMessage');
      if (element) {
        element.textContent = text || '';
        element.classList.toggle('is-error', Boolean(isError));
      }
    },

    providerLabel(providerId, providers = this.providers || []) {
      const provider = providers.find((item) => item.id === providerId || item.publicId === providerId);
      return provider ? provider.publicId || provider.name || provider.id : providerId;
    },

    accountStatus(account) {
      if (account.enabled === false) return '已禁用';
      if (account.providerId === 'doubaochat' && account.accountInfo?.nodeChatVerifiedAt) return 'Node 聊天已验证';
      if (account.providerId === 'doubaochat' && account.accountInfo?.browserChatVerifiedAt) return '网页聊天已验证';
      if (account.providerId === 'doubaochat' && account.accountInfo?.credentialVerification === 'conversation-list') return '会话列表已验证';
      // API 凭证入库仅校验格式，调度启用状态不能充当远端鉴权成功证据。
      if (account.accountInfo?.credentialVerification === 'format-only' || ['qwen-api', 'doubaapi', 'doubao-api', 'doubaochat'].includes(account.providerId)) return '已配置，未远端验证';
      return '已登录';
    },

    savedAccountMessage(account, providerId = account?.providerId) {
      if (providerId === 'doubaochat' && account?.accountInfo?.nodeChatVerifiedAt) return '账号已保存，Node 聊天已验证。';
      if (providerId === 'doubaochat' && account?.accountInfo?.browserChatVerifiedAt) return '账号已保存，网页聊天已验证；Node 聊天将在首次真实请求成功后验证。';
      if (account?.accountInfo?.credentialVerification === 'conversation-list') return '账号已保存，会话列表访问已验证。';
      if (['qwen-api', 'doubaapi', 'doubao-api'].includes(providerId)) return 'API 账号已保存，凭证格式已校验；尚未进行远端验证。';
      if (account?.accountInfo?.credentialVerificationStatus === 'failed') return `账号已保存。${this.verificationMessage(account)}`;
      if (account?.accountInfo?.credentialVerification === 'format-only') return '账号已保存，凭证格式已校验；远端访问未验证，可点击“验证登录”复验。';
      return '登录成功，账号已保存。';
    },

    verificationMessage(account) {
      if (account?.accountInfo?.nodeChatVerifiedAt) return 'Node 聊天已验证。';
      if (account?.accountInfo?.browserChatVerifiedAt) return '网页聊天已验证；Node 聊天仍待首次真实请求。';
      if (account?.accountInfo?.credentialVerification === 'conversation-list') return '会话列表访问已验证；聊天和语音能力需分别验收。';
      const reasons = { auth: '登录已失效', risk: '接口拒绝访问', timeout: '请求超时', network: '网络请求失败',
        response: '响应格式未确认', anonymous: '返回匿名状态', business: '上游业务拒绝', busy: '验证服务忙',
        size: '响应超过大小限制', redirect: '上游返回重定向', credentials: '凭据格式无效', http: 'HTTP请求失败', cancelled: '验证已取消' };
      return `账号已保留，远端访问未验证（${reasons[account?.accountInfo?.credentialVerificationError] || '未通过会话列表校验'}）。`;
    },

    async verifyAccount(accountId) {
      this.verifyingAccounts ||= new Set();
      if (this.verifyingAccounts.has(accountId)) return;
      this.verifyingAccounts.add(accountId);
      this.message('正在验证所选豆包账号的会话列表访问…');
      try {
        const result = await this.request(`/api/chat2api/accounts/${encodeURIComponent(accountId)}/verify`, { method: 'POST', body: '{}' });
        await this.refresh();
        this.message(this.verificationMessage(result.account));
      } catch (error) { this.message(error.message, true); }
      finally { this.verifyingAccounts.delete(accountId); }
    },

    async refresh() {
      try {
        const [config, providers, accounts, apiKeys, modelMappings] = await Promise.all([
          this.request('/api/chat2api/config'), this.request('/api/chat2api/providers'),
          this.request('/api/chat2api/accounts'), this.request('/api/chat2api/api-keys'), this.request('/api/chat2api/model-mappings'),
        ]);
        this.render({ config, providers, accounts, apiKeys, modelMappings });
        this.message('');
      } catch (error) {
        this.message(`无法连接 Chat2API 代理：${error.message}。请先启动 chat2api.proxy。`, true);
      }
    },

    render(data) {
      const providers = Array.isArray(data.providers) ? data.providers : [];
      const accounts = Array.isArray(data.accounts) ? data.accounts : [];
      const apiKeys = Array.isArray(data.apiKeys) ? data.apiKeys : [];
      const mappings = Array.isArray(data.modelMappings) ? data.modelMappings : [];
      const content = document.getElementById('chat2apiContent');
      if (!content) return;
      // 仅隐藏新增认证入口，保留历史账号和模型映射的提供商列表。
      const providerOptions = providers.filter(provider => !["deepseek", "kimi"].includes(provider.id)).map((provider) => `<option value="${this.escapeHtml(provider.id)}">${this.escapeHtml(this.providerLabel(provider.id, providers))}</option>`).join('');
      const mappingProviderOptions = ['<option value="">自动选择 Provider</option>', ...providers.map((provider) => `<option value="${this.escapeHtml(provider.id)}">${this.escapeHtml(this.providerLabel(provider.id, providers))}</option>`)].join('');
      const mappingAccountOptions = ['<option value="">自动选择账号</option>', ...accounts.map((account) => `<option value="${this.escapeHtml(account.accountId || account.id)}">${this.escapeHtml(account.label || account.name || account.accountId || account.id)}（${this.escapeHtml(this.providerLabel(account.providerId, providers))}）</option>`)].join('');
      const accountRows = accounts.length ? accounts.map((account) => `<div class="chat2api-list-row"><span>${this.escapeHtml(account.label || account.accountId)} <small class="chat2api-secondary-text">${this.escapeHtml(this.providerLabel(account.providerId, providers))}</small></span><span class="chat2api-row-actions"><span class="chat2api-success-text">${this.escapeHtml(this.accountStatus(account))}</span>${account.providerId === 'doubaochat' ? `<button class="task-card-btn" data-chat2api-account-verify="${this.escapeHtml(account.accountId)}">验证登录</button>` : ''}<button class="task-card-btn" data-chat2api-account-web="${this.escapeHtml(account.accountId)}">打开外部网页</button><button class="task-card-btn" data-chat2api-account-toggle="${this.escapeHtml(account.accountId)}">${account.enabled === false ? '启用' : '禁用'}</button><button class="task-card-btn danger" data-chat2api-account-delete="${this.escapeHtml(account.accountId)}">删除</button></span></div>`).join('') : '<div class="chat2api-empty">暂无已配置账号</div>';
      const keyRows = apiKeys.length ? apiKeys.map((key) => `<div class="chat2api-list-row"><span>${this.escapeHtml(key.label || key.id)}</span><span class="chat2api-row-actions"><code class="chat2api-code">${this.escapeHtml(key.maskedValue || '')}</code><button class="task-card-btn" data-chat2api-key-disable="${this.escapeHtml(key.id)}">禁用</button><button class="task-card-btn danger" data-chat2api-key-delete="${this.escapeHtml(key.id)}">删除</button></span></div>`).join('') : '<div class="chat2api-empty">暂无 API Key</div>';
      const mappingRows = mappings.length ? mappings.map((mapping) => `<div class="chat2api-mapping-row"><span class="chat2api-mapping-values"><code class="chat2api-code">${this.escapeHtml(mapping.model)}</code><span class="chat2api-secondary-text">→</span><code class="chat2api-code">${this.escapeHtml(mapping.actualModel)}</code><small class="chat2api-secondary-text">${mapping.builtinDefault ? '内置默认 · ' : ''}${this.escapeHtml(this.providerLabel(mapping.preferredProviderId || mapping.providerId, providers) || '自动 Provider')}${mapping.application ? ` · 应用 ${this.escapeHtml(mapping.application)}` : ''}${mapping.parameters?.voice ? ` · 默认音色 ${this.escapeHtml(mapping.parameters.voice)}` : ''}</small></span><span class="chat2api-row-actions"><button class="task-card-btn" data-chat2api-mapping-edit="${this.escapeHtml(mapping.model)}">编辑</button>${mapping.builtinDefault ? '' : `<button class="task-card-btn danger" data-chat2api-mapping-delete="${this.escapeHtml(mapping.model)}">删除</button>`}</span></div>`).join('') : '<div class="chat2api-empty">未配置自定义映射，使用内置模型规则</div>';
      const mappingEditor = `<div id="chat2apiMappingEditor" class="chat2api-mapping-editor" hidden><div class="chat2api-section-heading"><h5 id="chat2apiMappingEditorTitle" class="chat2api-editor-title">新增模型映射</h5><button class="task-card-btn" id="chat2apiMappingCancel" hidden>取消编辑</button></div><div class="chat2api-mapping-form"><label class="chat2api-field">请求模型<input id="chat2apiMappingModel" placeholder="例如 qiaoxiaojiao"></label><label class="chat2api-field">实际模型<input id="chat2apiMappingActualModel" placeholder="例如 qwen-api/qwen-audio-3.1-tts-flash"></label><label class="chat2api-field">优先 Provider<select id="chat2apiMappingProvider">${mappingProviderOptions}</select></label><label class="chat2api-field">优先账号<select id="chat2apiMappingAccount">${mappingAccountOptions}</select></label><label class="chat2api-field">应用<select id="chat2apiMappingApplication"><option value="">使用模型默认应用</option><option value="chat">chat（文字聊天）</option><option value="tts">tts（语音合成）</option></select></label><label class="chat2api-field">默认音色 ID<input id="chat2apiMappingVoice" maxlength="512" placeholder="例如 qiaoxiaojiao_v3.1"></label><label class="chat2api-field">默认语速倍率<input id="chat2apiMappingSpeed" type="number" min="0.25" max="4" step="0.01" placeholder="留空使用模型默认"></label><label class="chat2api-field">默认音量<input id="chat2apiMappingVolume" type="number" min="0" max="100" step="1" placeholder="留空使用模型默认"></label><label class="chat2api-field">音频格式<select id="chat2apiMappingFormat"><option value="">使用模型默认格式</option><option value="wav">wav</option></select></label></div><p class="chat2api-secondary-text">应用和参数留空时保留原文字映射行为；请求中的显式合成参数优先于映射默认值。</p><button class="task-card-btn primary chat2api-save-button" id="chat2apiMappingSave">保存映射</button></div>`;
      const config = data.config || {};
      const doubaoWebViewSection = '<section class="chat2api-section"><h4 class="chat2api-section-title">豆包签名页面</h4><label class="chat2api-checkbox"><input type="checkbox" id="chat2apiCloseWebViewAfterSign" disabled> 签名成功后关闭 WebView（Android 直连）</label><p class="chat2api-secondary-text">默认关闭。开启后在下次成功获取签名时释放后台页面，保留登录态；需要重新签名时会重新加载官网。网页兼容模式不关闭，需要新版 min APK。</p></section>';
      const configSection = `<section class="chat2api-section chat2api-section-wide"><h4 class="chat2api-section-title">代理配置</h4><div class="chat2api-config-grid"><label class="chat2api-field">监听地址<input id="chat2apiConfigHost" value="${this.escapeHtml(config.host || '127.0.0.1')}"></label><label class="chat2api-field">端口<input id="chat2apiConfigPort" type="number" value="${this.escapeHtml(config.port || 8080)}"></label><label class="chat2api-field">负载均衡<select id="chat2apiConfigStrategy"><option value="round-robin" ${config.loadBalanceStrategy === 'round-robin' ? 'selected' : ''}>轮询</option><option value="fill-first" ${config.loadBalanceStrategy === 'fill-first' ? 'selected' : ''}>最低用量</option><option value="failover" ${config.loadBalanceStrategy === 'failover' ? 'selected' : ''}>故障转移</option></select></label><label class="chat2api-field">原始日志最大字节数<input id="chat2apiConfigRawTrafficMaxBytes" type="number" min="1024" max="2097152" step="1" value="${this.escapeHtml(config.rawTrafficMaxBytes || 262144)}"></label><label class="chat2api-field">原始日志模式<select id="chat2apiConfigRawTrafficMode"><option value="full" ${config.rawTrafficMode !== 'compact' ? 'selected' : ''}>完整（含 URL、请求头和原始数据）</option><option value="compact" ${config.rawTrafficMode === 'compact' ? 'selected' : ''}>简洁（模型、文本和输出）</option></select></label></div><label class="chat2api-checkbox"><input type="checkbox" id="chat2apiConfigApiKey" ${config.enableApiKey !== false ? 'checked' : ''}> 启用 API Key 鉴权</label><label class="chat2api-checkbox"><input type="checkbox" id="chat2apiConfigDebugRawTraffic" ${config.debugRawTraffic === true ? 'checked' : ''}> 记录发给 AI 的原始请求和返回结果</label><div class="chat2api-secondary-text">调试日志默认关闭；简洁模式只记录模型、用户文本和最终输出，不记录原始 URL、请求头或流式分块。</div><button class="task-card-btn primary chat2api-save-button" id="chat2apiSaveConfig">保存配置</button></section>`;
      content.innerHTML = '<div class="chat2api-grid">' +
        configSection + doubaoWebViewSection +
        '<section class="chat2api-section"><h4 class="chat2api-section-title">外部认证</h4>' +
          `<select id="chat2apiProvider" class="chat2api-select">${providerOptions}</select>` +
          '<div id="chat2apiCredentialFields" class="chat2api-credential-fields"></div>' +
          '<div id="chat2apiManualHint" class="chat2api-secondary-text">选择 Provider 后，当前 Provider 可填写对应字段或粘贴完整 Cookie；也可点击外部登录，通过服务器网页登录。</div>' +
          '<div class="chat2api-actions"><button class="task-card-btn primary" id="chat2apiManualAdd">添加外部认证</button><button class="task-card-btn" id="chat2apiOpenLogin" hidden>外部登录</button><button class="task-card-btn primary" id="chat2apiCompleteLogin" hidden>完成登录</button></div>' +
        '</section>' +
        '<section class="chat2api-section"><h4 class="chat2api-section-title">已配置账号</h4><p class="chat2api-secondary-text">已有账号会自动选择；可复用项目旧登录资料。没有可用资料时请先登录，模型映射可省略。</p><div id="chat2apiAccounts">' + accountRows + '</div></section>' +
        '<section class="chat2api-section chat2api-section-wide"><div class="chat2api-section-heading"><h4 class="chat2api-section-title">代理 API Key</h4><button class="task-card-btn" id="chat2apiCreateKey">新建 Key</button></div><div>' + keyRows + '</div></section>' +
        '<section class="chat2api-section chat2api-section-wide"><p class="chat2api-secondary-text">不配置映射也可使用内置模型；自定义规则优先，删除自定义覆盖会恢复内置默认。</p><div class="chat2api-section-heading"><h4 class="chat2api-section-title">模型映射</h4><button class="task-card-btn primary" id="chat2apiMappingNew">新增映射</button></div><div>' + mappingRows + '</div>' + mappingEditor + '</section>' +
      '</div>';
      this.providers = providers;
      this.accounts = accounts;
      this.modelMappings = mappings;
      const select = document.getElementById('chat2apiProvider');
      const renderFields = () => this.renderCredentialFields(select && select.value);
      if (select) select.addEventListener('change', renderFields);
      const openButton = document.getElementById('chat2apiOpenLogin');
      if (openButton) openButton.addEventListener('click', () => this.startLogin(select.value));
      const manualButton = document.getElementById('chat2apiManualAdd');
      if (manualButton) manualButton.addEventListener('click', () => this.addManualAccount());
      const completeButton = document.getElementById('chat2apiCompleteLogin');
      if (completeButton) completeButton.addEventListener('click', () => this.completeLogin());
      const keyButton = document.getElementById('chat2apiCreateKey');
      if (keyButton) keyButton.addEventListener('click', () => this.createKey());
      this.renderDoubaoWebViewConfig();
      document.getElementById('chat2apiCloseWebViewAfterSign')?.addEventListener('change', event => this.saveDoubaoWebViewConfig(event.target.checked));
      const saveConfigButton = document.getElementById('chat2apiSaveConfig');
      if (saveConfigButton) saveConfigButton.addEventListener('click', () => this.saveConfig());
      const exportConfigButton = document.getElementById('chat2apiExportConfig');
      if (exportConfigButton) exportConfigButton.addEventListener('click', () => this.exportConfig());
      const exportAccountsButton = document.getElementById('chat2apiExportAccounts');
      if (exportAccountsButton) exportAccountsButton.addEventListener('click', () => this.exportAccountCredentials());
      const importConfigButton = document.getElementById('chat2apiImportConfig');
      if (importConfigButton) importConfigButton.addEventListener('click', () => this.openImportPicker());
      const importFileInput = document.getElementById('chat2apiImportFile');
      if (importFileInput) importFileInput.addEventListener('change', () => this.importConfigFile(importFileInput.files && importFileInput.files[0]));
      const importAccountsButton = document.getElementById('chat2apiImportAccounts');
      if (importAccountsButton) importAccountsButton.addEventListener('click', () => this.openAccountImportPicker());
      const importAccountsInput = document.getElementById('chat2apiImportAccountsFile');
      if (importAccountsInput) importAccountsInput.addEventListener('change', () => this.importAccountCredentialsFile(importAccountsInput.files && importAccountsInput.files[0]));
      const importLegacyButton = document.getElementById('chat2apiImportLegacy');
      if (importLegacyButton) importLegacyButton.addEventListener('click', () => this.importLegacyData());
      const newMappingButton = document.getElementById('chat2apiMappingNew');
      if (newMappingButton) newMappingButton.addEventListener('click', () => this.openMappingEditor());
      const saveMappingButton = document.getElementById('chat2apiMappingSave');
      if (saveMappingButton) saveMappingButton.addEventListener('click', () => this.saveModelMapping());
      const cancelMappingButton = document.getElementById('chat2apiMappingCancel');
      if (cancelMappingButton) cancelMappingButton.addEventListener('click', () => this.resetMappingEditor());
      content.querySelectorAll('[data-chat2api-account-verify]').forEach((button) => button.addEventListener('click', () => this.verifyAccount(button.dataset.chat2apiAccountVerify)));
      content.querySelectorAll('[data-chat2api-account-toggle]').forEach((button) => button.addEventListener('click', () => this.updateAccount(button.dataset.chat2apiAccountToggle, button.textContent === '启用')));
      content.querySelectorAll('[data-chat2api-account-web]').forEach((button) => button.addEventListener('click', () => this.openExternalAccountWeb(button.dataset.chat2apiAccountWeb)));
      content.querySelectorAll('[data-chat2api-account-delete]').forEach((button) => button.addEventListener('click', () => this.deleteAccount(button.dataset.chat2apiAccountDelete)));
      content.querySelectorAll('[data-chat2api-key-disable]').forEach((button) => button.addEventListener('click', () => this.disableKey(button.dataset.chat2apiKeyDisable)));
      content.querySelectorAll('[data-chat2api-key-delete]').forEach((button) => button.addEventListener('click', () => this.deleteKey(button.dataset.chat2apiKeyDelete)));
      content.querySelectorAll('[data-chat2api-mapping-edit]').forEach((button) => button.addEventListener('click', () => this.openMappingEditor((this.modelMappings || []).find((mapping) => mapping.model === button.dataset.chat2apiMappingEdit))));
      content.querySelectorAll('[data-chat2api-mapping-delete]').forEach((button) => button.addEventListener('click', () => this.deleteModelMapping(button.dataset.chat2apiMappingDelete)));
      renderFields();
    },

    openMappingEditor(mapping) {
      const editor = document.getElementById('chat2apiMappingEditor');
      const modelInput = document.getElementById('chat2apiMappingModel');
      const actualModelInput = document.getElementById('chat2apiMappingActualModel');
      const providerSelect = document.getElementById('chat2apiMappingProvider');
      const accountSelect = document.getElementById('chat2apiMappingAccount');
      const title = document.getElementById('chat2apiMappingEditorTitle');
      const cancelButton = document.getElementById('chat2apiMappingCancel');
      if (!editor || !modelInput || !actualModelInput || !providerSelect || !accountSelect) return;
      const current = mapping && typeof mapping === 'object' ? mapping : null;
      this.mappingEditingModel = current ? current.model : null;
      editor.hidden = false;
      modelInput.value = current ? current.model || '' : '';
      actualModelInput.value = current ? current.actualModel || '' : '';
      providerSelect.value = current ? current.preferredProviderId || current.providerId || '' : '';
      accountSelect.value = current ? current.preferredAccountId || current.accountId || '' : '';
      // 账号被禁用、删除或 Provider 暂不可见时仍保留显式绑定，不能在编辑保存时偷偷改成自动选取。
      const preferences = [[providerSelect, current?.preferredProviderId || current?.providerId],
        [accountSelect, current?.preferredAccountId || current?.accountId]];
      for (const [select, value] of preferences) {
        if (!value || select.value === value) continue;
        const option = document.createElement('option');
        option.value = value;
        option.textContent = `${value}（当前绑定，暂不可用）`;
        select.appendChild(option);
        select.value = value;
      }
      const defaults = { Application: current?.application, Voice: current?.parameters?.voice,
        Speed: current?.parameters?.speed, Volume: current?.parameters?.volume, Format: current?.parameters?.format };
      for (const [name, value] of Object.entries(defaults)) {
        const input = document.getElementById(`chat2apiMapping${name}`);
        if (input) input.value = value ?? '';
      }
      if (title) title.textContent = current ? '编辑模型映射' : '新增模型映射';
      if (cancelButton) cancelButton.hidden = !current;
      modelInput.focus();
    },

    resetMappingEditor() {
      const editor = document.getElementById('chat2apiMappingEditor');
      if (editor) editor.hidden = true;
      this.mappingEditingModel = null;
    },

    async saveModelMapping() {
      const modelInput = document.getElementById('chat2apiMappingModel');
      const actualModelInput = document.getElementById('chat2apiMappingActualModel');
      const providerSelect = document.getElementById('chat2apiMappingProvider');
      const accountSelect = document.getElementById('chat2apiMappingAccount');
      const model = modelInput && modelInput.value.trim();
      const actualModel = actualModelInput && actualModelInput.value.trim();
      if (!model || !actualModel) {
        this.message('请求模型和实际模型不能为空。', true);
        return;
      }
      const payload = { model, actualModel };
      if (providerSelect && providerSelect.value) payload.preferredProviderId = providerSelect.value;
      if (accountSelect && accountSelect.value) payload.preferredAccountId = accountSelect.value;
      const application = document.getElementById('chat2apiMappingApplication')?.value;
      if (application) payload.application = application;
      // 只收集白名单业务参数，旧映射的空字段不写入，避免改变原文字路由。
      const parameters = {};
      for (const [name, suffix] of Object.entries({ voice: 'Voice', speed: 'Speed', volume: 'Volume', format: 'Format' })) {
        const value = document.getElementById(`chat2apiMapping${suffix}`)?.value.trim();
        if (!value) continue;
        parameters[name] = ['speed', 'volume'].includes(name) ? Number(value) : value;
      }
      const ranges = { speed: [0.25, 4, '语速倍率'], volume: [0, 100, '音量'] };
      for (const [name, [min, max, title]] of Object.entries(ranges)) {
        if (Object.hasOwn(parameters, name) && (!Number.isFinite(parameters[name]) || parameters[name] < min || parameters[name] > max)) {
          this.message(`${title}必须在 ${min} 至 ${max} 之间。`, true);
          return;
        }
      }
      if (Object.keys(parameters).length) payload.parameters = parameters;
      try {
        await this.request('/api/chat2api/model-mappings', { method: 'POST', body: JSON.stringify(payload) });
        if (this.mappingEditingModel && this.mappingEditingModel !== model) {
          await this.request(`/api/chat2api/model-mappings/${encodeURIComponent(this.mappingEditingModel)}`, { method: 'DELETE' });
        }
        this.mappingEditingModel = null;
        await this.refresh();
        this.message('模型映射已保存。');
      } catch (error) { this.message(`模型映射保存失败：${error.message}`, true); }
    },

    async deleteModelMapping(model) {
      if (!window.confirm(`确定删除模型映射“${model}”吗？`)) return;
      try {
        await this.request(`/api/chat2api/model-mappings/${encodeURIComponent(model)}`, { method: 'DELETE' });
        await this.refresh();
        this.message('模型映射已删除。');
      } catch (error) { this.message(`模型映射删除失败：${error.message}`, true); }
    },

    renderCredentialFields(providerId) {
      const provider = (this.providers || []).find((item) => item.id === providerId);
      const fields = provider && provider.credentialFields && provider.credentialFields.length ? provider.credentialFields : [{ name: 'token', label: 'Token / Cookie', type: 'password', required: true }];
      const container = document.getElementById('chat2apiCredentialFields');
      if (!container) return;
      const fieldMarkup = fields.map((field) => {
        const label = this.escapeHtml(field.label || field.name);
        const name = this.escapeHtml(field.name);
        const placeholder = this.escapeHtml(field.placeholder || field.helpText || '');
        if (field.type === 'textarea') {
          return `<label class="chat2api-field">${label}<textarea data-chat2api-credential="${name}" placeholder="${placeholder}"></textarea></label>`;
        }
        return `<label class="chat2api-field">${label}<input data-chat2api-credential="${name}" type="${field.type === 'text' ? 'text' : 'password'}" placeholder="${placeholder}"></label>`;
      }).join('');
      const cookieFields = provider && Array.isArray(provider.manualCookieFields) ? provider.manualCookieFields : [];
      const supportsCookie = cookieFields.length > 0 || (provider && provider.authType === 'cookie');
      const hasCookieField = fields.some((field) => ['cookie', 'cookies'].includes(field.name));
      const cookieNames = cookieFields.length > 0 ? cookieFields.map((field) => this.escapeHtml(field.name)).join('、') : 'Provider 所需 Cookie';
      const cookieMarkup = supportsCookie && !hasCookieField
        ? '<label class="chat2api-field">完整 Cookie<textarea id="chat2apiManualCookie" rows="4" placeholder="粘贴浏览器复制的完整 Cookie 字符串"></textarea></label>'
        : '';
      container.innerHTML = fieldMarkup + cookieMarkup;
      const hint = document.getElementById('chat2apiManualHint');
      const isApi = ['qwen-api', 'doubaapi', 'doubao-api'].includes(providerId);
      if (hint) hint.textContent = supportsCookie
        ? `当前 Provider 按 Chat2API 规则填写字段，或粘贴完整 Cookie（支持提取：${cookieNames}）；也可点击外部登录，通过服务器网页登录。`
        : '按 Chat2API 的 Provider 字段填写 Token、Ticket 等凭据；也可点击外部登录，通过服务器网页登录。';
      if (hint && isApi) hint.textContent = '填写 API Key，可在添加 API 账号时填写可选端点与资源 ID；留空使用官方默认。保存只校验格式，不发送远端合成或登录请求，账号显示未远端验证。';
      const openButton = document.getElementById('chat2apiOpenLogin');
      const completeButton = document.getElementById('chat2apiCompleteLogin');
      const hasNativeLogin = typeof window !== 'undefined' && window.NativeControl && typeof window.NativeControl.openChat2ApiLogin === 'function';
      if (openButton) openButton.hidden = isApi || (!hasNativeLogin && !window.Chat2APIRemoteLogin);
      if (completeButton) completeButton.hidden = !this.loginSession;
    },

    async addManualAccount() {
      const providerSelect = document.getElementById('chat2apiProvider');
      if (!providerSelect || !providerSelect.value) {
        this.message('请选择 Provider。', true);
        return;
      }
      const credentials = {};
      document.querySelectorAll('[data-chat2api-credential]').forEach((element) => {
        if (element.value && element.value.trim()) credentials[element.dataset.chat2apiCredential] = element.value.trim();
      });
      const cookieElement = document.getElementById('chat2apiManualCookie');
      try {
        const result = await this.request('/api/chat2api/accounts/manual', {
          method: 'POST',
          body: JSON.stringify({ providerId: providerSelect.value, credentials, cookie: cookieElement ? cookieElement.value.trim() : '' }),
        });
        document.querySelectorAll('[data-chat2api-credential]').forEach((element) => { element.value = ''; });
        if (cookieElement) cookieElement.value = '';
        await this.refresh();
        this.message(this.savedAccountMessage(result.account, providerSelect.value));
      } catch (error) { this.message(`外部认证添加失败：${error.message}`, true); }
    },

    async startLogin(providerId, onSaved) {
      try {
        if (!window.NativeControl?.openChat2ApiLogin && window.Chat2APIRemoteLogin) {
          await window.Chat2APIRemoteLogin.open({ providerId, instanceId: this.instanceId });
          return;
        }
        this.loginSession = await this.request('/api/chat2api/oauth/start', { method: 'POST', body: JSON.stringify({ providerId }) });
        if (onSaved) this.loginSession.onSaved = onSaved;
        const completeButton = document.getElementById('chat2apiCompleteLogin');
        if (completeButton) completeButton.hidden = false;
        if (this.loginSession.androidWebView
          && window.NativeControl
          && typeof window.NativeControl.openChat2ApiLogin === 'function') {
          const opened = window.NativeControl.openChat2ApiLogin(JSON.stringify(this.loginSession));
          if (opened) {
            this.message('已打开 Android 隔离登录页，顶部可完成或取消；捕获到凭据后会校验并保存账号，未远端验证的账号会明确标注。');
            return;
          }
          this.message('Android 隔离登录页打开失败，已回退到手工凭据方式。', true);
        }
        if (onSaved && window.Chat2APIRemoteLogin) {
          this.loginSession = null;
          await window.Chat2APIRemoteLogin.open({ providerId, instanceId: this.instanceId, onSaved });
          return;
        }
        const loginWindow = window.open(this.loginSession.loginUrl, '_blank', 'noopener');
        this.message(loginWindow ? '已打开官方登录页，登录后将 Token/Cookie 粘贴到下方。' : '浏览器阻止了弹窗，请手动打开登录地址：' + this.loginSession.loginUrl);
      } catch (error) {
        if (onSaved) throw error;
        this.message(error.message, true);
      }
    },

    async completeNativeLogin(nativeResult) {
      if (!this.loginSession) {
        this.message('没有等待完成的 Android 登录。', true);
        return;
      }
      if (!nativeResult || nativeResult.success !== true) {
        this.message(nativeResult && nativeResult.error ? nativeResult.error : 'Android 登录未完成。', true);
        return;
      }
      if (nativeResult.state !== this.loginSession.state || nativeResult.providerId !== this.loginSession.providerId) {
        this.message('Android 登录结果与当前登录会话不匹配。', true);
        return;
      }
      const session = this.loginSession;
      try {
        const savedResult = await this.request('/api/chat2api/oauth/complete', {
          method: 'POST',
          body: JSON.stringify({
            state: session.state,
            providerId: session.providerId,
            credentials: nativeResult.credentials && typeof nativeResult.credentials === 'object' ? nativeResult.credentials : {},
          }),
        });
        // 请求期间可能开始另一个登录，迟到结果不能清理新的会话。
        if (this.loginSession !== session) return;
        this.loginSession = null;
        if (window.NativeControl && typeof window.NativeControl.closeChat2ApiLogin === 'function') {
          window.NativeControl.closeChat2ApiLogin();
        }
        if (session.onSaved) return session.onSaved();
        await this.refresh();
        this.message(this.savedAccountMessage(savedResult.account));
      } catch (error) { this.message(error.message, true); }
    },

    async completeLogin() {
      if (!this.loginSession) { this.message('请先点击“打开登录页”。', true); return; }
      const credentials = {};
      document.querySelectorAll('[data-chat2api-credential]').forEach((element) => { if (element.value) credentials[element.dataset.chat2apiCredential] = element.value; });
      const cookieElement = document.getElementById('chat2apiManualCookie');
      try {
        const result = await this.request('/api/chat2api/oauth/complete', { method: 'POST', body: JSON.stringify({ state: this.loginSession.state, providerId: this.loginSession.providerId, credentials, cookie: cookieElement ? cookieElement.value.trim() : '' }) });
        this.loginSession = null;
        await this.refresh();
        this.message(this.savedAccountMessage(result.account));
      } catch (error) { this.message(error.message, true); }
    },

    async createKey() {
      const label = window.prompt('请输入 API Key 名称', '控制端');
      if (label === null) return;
      try {
        const result = await this.request('/api/chat2api/api-keys', { method: 'POST', body: JSON.stringify({ label }) });
        window.prompt('API Key 仅显示这一次，请复制保存：', result.value);
        await this.refresh();
      } catch (error) { this.message(error.message, true); }
    },

    async saveConfig() {
      try {
        await this.request('/api/chat2api/config', { method: 'PUT', body: JSON.stringify({
          host: document.getElementById('chat2apiConfigHost').value.trim(),
          port: Number(document.getElementById('chat2apiConfigPort').value),
          loadBalanceStrategy: document.getElementById('chat2apiConfigStrategy').value,
          enableApiKey: document.getElementById('chat2apiConfigApiKey').checked,
          debugRawTraffic: document.getElementById('chat2apiConfigDebugRawTraffic').checked,
          rawTrafficMaxBytes: Number(document.getElementById('chat2apiConfigRawTrafficMaxBytes').value),
          rawTrafficMode: document.getElementById('chat2apiConfigRawTrafficMode').value,
        }) });
        this.message('配置已保存；监听地址/端口变更需重启 chat2api.proxy，日志开关和模式对下一次请求生效。');
      } catch (error) { this.message(error.message, true); }
    },

    async blobToBase64(blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
      }
      return window.btoa(binary);
    },

    async saveExportBlob(blob, fileName) {
      const nativeBridge = typeof window !== 'undefined' ? window.NativeControl : null;
      if (nativeBridge && typeof nativeBridge.saveDownloadFile === 'function') {
        const result = JSON.parse(nativeBridge.saveDownloadFile(
          fileName,
          'application/json',
          await this.blobToBase64(blob)
        ));
        if (!result || result.ok !== true) {
          throw new Error(result && result.error ? result.error : 'Android Download 保存失败');
        }
        return true;
      }
      const downloadUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(downloadUrl);
      return false;
    },

    async exportConfig() {
      try {
        const response = await fetch(`${this.baseUrl}/api/chat2api/export`, { headers: { Accept: 'application/json' } });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error && body.error.message ? body.error.message : `请求失败 (${response.status})`);
        }
        const blob = await response.blob();
        const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
        const savedNatively = await this.saveExportBlob(blob, `chat2api-config-${stamp}.json`);
        this.message(savedNatively
          ? '配置已保存到 Download 文件夹。文件包含账号 Token/Cookie 等敏感凭据，不包含 API Key 原文。'
          : '配置已导出。文件包含账号 Token/Cookie 等敏感凭据，不包含 API Key 原文。');
      } catch (error) { this.message(`配置导出失败：${error.message}`, true); }
    },

    async exportAccountCredentials() {
      try {
        const response = await fetch(`${this.baseUrl}/api/chat2api/accounts/export`, { headers: { Accept: 'application/json' } });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error && body.error.message ? body.error.message : `请求失败 (${response.status})`);
        }
        const blob = await response.blob();
        const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
        const savedNatively = await this.saveExportBlob(blob, `chat2api-accounts-${stamp}.json`);
        this.message(savedNatively
          ? '账号凭证已保存到 Download 文件夹。文件包含 Token/Cookie 等敏感凭据，请妥善保管。'
          : '账号凭证已导出。文件包含 Token/Cookie 等敏感凭据，请妥善保管。');
      } catch (error) { this.message(`账号凭证导出失败：${error.message}`, true); }
    },

    openAccountImportPicker() {
      const input = document.getElementById('chat2apiImportAccountsFile');
      if (input) {
        input.value = '';
        input.click();
      }
    },

    renderAccountImportPreview(preview) {
      const old = document.getElementById('chat2apiAccountImportPreview');
      if (old) old.remove();
      const host = document.getElementById('chat2apiContent');
      if (!host) return;
      const items = Array.isArray(preview.items) ? preview.items : [];
      const rows = items.map((item) => `<tr><td>${this.escapeHtml(item.providerId)}</td><td>${this.escapeHtml(item.label || '')}</td><td>${this.escapeHtml(item.email || item.phone || '')}</td><td>${this.escapeHtml(item.accountId)}</td><td>${this.escapeHtml(item.action)}</td><td>${item.secretConfigured ? '已配置' : '缺少凭证'}</td></tr>`).join('');
      const panel = document.createElement('section');
      panel.id = 'chat2apiAccountImportPreview';
      panel.className = 'chat2api-section chat2api-section-wide';
      panel.innerHTML = `<h4 class="chat2api-section-title">账号凭证导入预览</h4><div class="chat2api-secondary-text">新增 ${Number(preview.counts?.new || 0)} 个，更新 ${Number(preview.counts?.update || 0)} 个，无效 ${Number(preview.counts?.invalid || 0)} 个。凭证值已隐藏。</div><div class="chat2api-table-wrap"><table class="chat2api-table"><thead><tr><th>Provider</th><th>Label</th><th>邮箱/手机号</th><th>账号 ID</th><th>动作</th><th>凭证</th></tr></thead><tbody>${rows}</tbody></table></div>`;
      host.prepend(panel);
    },

    async importAccountCredentialsFile(file) {
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const preview = await this.request('/api/chat2api/accounts/import/preview', { method: 'POST', body: JSON.stringify(data) });
        this.renderAccountImportPreview(preview);
        const counts = preview.counts || {};
        if (Number(counts.invalid || 0) > 0) {
          this.message('账号凭证导入预览包含无效 Provider，已禁止确认。', true);
          return;
        }
        const summary = `将新增 ${Number(counts.new || 0)} 个账号、更新 ${Number(counts.update || 0)} 个账号。同一账号 ID 会更新本地凭证，不会删除其他账号。文件包含敏感凭证，确认继续吗？`;
        if (!window.confirm(summary)) {
          this.message('已取消账号凭证导入。');
          return;
        }
        const result = await this.request('/api/chat2api/accounts/import/merge', { method: 'POST', body: JSON.stringify({ data, confirmation: preview.confirmation, confirmed: true }) });
        await this.refresh();
        this.message(`账号凭证导入完成：新增 ${Number((result.counts || {}).new || 0)} 个，更新 ${Number((result.counts || {}).update || 0)} 个。`);
      } catch (error) { this.message(`账号凭证导入失败：${error.message}`, true); }
    },

    async openExternalAccountWeb(accountId) {
      try {
        if (!window.NativeControl?.openChat2ApiAccountWeb && window.Chat2APIRemoteLogin) {
          const accounts = await this.request('/api/chat2api/accounts');
          const account = accounts.find(item => item.accountId === accountId);
          if (!account) throw new Error('账号不存在');
          await window.Chat2APIRemoteLogin.open({ providerId: account.providerId, accountId, instanceId: this.instanceId });
          return;
        }
        const session = await this.request(`/api/chat2api/accounts/${encodeURIComponent(accountId)}/web-session`, { method: 'POST', body: '{}' });
        const nativeSession = {
          ...session,
          consumeUrl: `${this.baseUrl.replace(/\/+$/, '')}/api/chat2api/accounts/web-session/consume`,
        };
        const hasNativeWeb = typeof window !== 'undefined' && window.NativeControl && typeof window.NativeControl.openChat2ApiAccountWeb === 'function';
        if (!hasNativeWeb) {
          this.message('当前环境没有 Android 隔离 WebView，请在 offline APK 中打开外部网页。', true);
          return;
        }
        if (!window.NativeControl.openChat2ApiAccountWeb(JSON.stringify(nativeSession))) {
          throw new Error('Android 隔离 WebView 未能启动');
        }
      } catch (error) { this.message(`打开外部网页失败：${error.message}`, true); }
    },

    openImportPicker() {
      const input = document.getElementById('chat2apiImportFile');
      if (input) {
        input.value = '';
        input.click();
      }
    },

    async importConfigFile(file) {
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const preview = await this.request('/api/chat2api/import/preview', { method: 'POST', body: JSON.stringify(data) });
        const counts = preview.counts || {};
        const config = preview.config || {};
        const hasCredentials = Array.isArray(preview.accounts) && preview.accounts.some((account) => account.secretConfigured);
        const summary = `将导入 Provider ${Number(counts.providers || 0)} 个、账号 ${Number(counts.accounts || 0)} 个、模型映射 ${Number(counts.modelMappings || 0)} 条${Object.keys(config).length > 0 ? '，并合并代理配置' : ''}`;
        const warning = hasCredentials ? '文件包含账号 Token/Cookie 等敏感凭据。' : '文件不包含可恢复的 API Key 原文。';
        if (!window.confirm(`${summary}。${warning}不会删除现有数据，确认继续吗？`)) {
          this.message('已取消 Chat2API 配置导入。');
          return;
        }
        const result = await this.request('/api/chat2api/import/merge', { method: 'POST', body: JSON.stringify({ data, confirmed: true }) });
        await this.refresh();
        this.message(`Chat2API 配置导入完成：账号 ${Number((result.counts || {}).accounts || 0)} 个。`);
      } catch (error) { this.message(`Chat2API 配置导入失败：${error.message}`, true); }
    },

    async importLegacyData() {
      try {
        const preview = await this.request('/api/chat2api/import/legacy/preview', { method: 'POST', body: '{}' });
        const counts = preview.counts || {};
        const config = preview.config || {};
        const summary = `将导入 Provider ${Number(counts.providers || 0)} 个、账号 ${Number(counts.accounts || 0)} 个、模型映射 ${Number(counts.modelMappings || 0)} 条`;
        const configSummary = Object.keys(config).length > 0 ? `，并更新代理配置${config.port ? `（端口 ${config.port}）` : ''}` : '';
        if (!window.confirm(`${summary}${configSummary}。不会删除现有数据，确认继续吗？`)) {
          this.message('已取消原 Chat2API 数据导入。');
          return;
        }
        const result = await this.request('/api/chat2api/import/legacy/merge', { method: 'POST', body: JSON.stringify({ confirmed: true }) });
        await this.refresh();
        this.message(`原 Chat2API 数据导入完成：账号 ${Number((result.counts || {}).accounts || 0)} 个。`);
      } catch (error) { this.message(`原 Chat2API 数据导入失败：${error.message}`, true); }
    },

    async updateAccount(accountId, enabled) {
      try { await this.request(`/api/chat2api/accounts/${encodeURIComponent(accountId)}`, { method: 'PUT', body: JSON.stringify({ enabled }) }); await this.refresh(); } catch (error) { this.message(error.message, true); }
    },

    async deleteAccount(accountId) {
      if (!window.confirm('确定删除这个账号吗？凭据将从本机删除。')) return;
      try { await this.request(`/api/chat2api/accounts/${encodeURIComponent(accountId)}`, { method: 'DELETE' }); await this.refresh(); } catch (error) { this.message(error.message, true); }
    },

    async disableKey(id) {
      try { await this.request(`/api/chat2api/api-keys/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ enabled: false }) }); await this.refresh(); } catch (error) { this.message(error.message, true); }
    },

    async deleteKey(id) {
      if (!window.confirm('确定删除这个 API Key 吗？')) return;
      try { await this.request(`/api/chat2api/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' }); await this.refresh(); } catch (error) { this.message(error.message, true); }
    },
  };

  window.Chat2APIControl = Chat2APIControl;
})();
