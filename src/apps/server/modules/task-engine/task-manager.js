const path = require('path');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const TaskIO = require('./task-io');
const NodeJsRunner = require('./nodejs-runner');
const { TaskRouteRegistry } = require('./task-route-registry');

let builtinRegistry = null;
try {
  builtinRegistry = require('./builtin-tasks/registry');
} catch (e) {
  /* 内置任务模块尚不存在 */
}

class TaskManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.taskIO = new TaskIO(options);
    this._serverExecutionDisabled = options.serverExecutionDisabled === true;
    this.nodeRunner = null;
    this.puppeteerRunner = null;
    if (!this._serverExecutionDisabled) {
      this.nodeRunner = new NodeJsRunner();
      // Android APK 节点不加载 Puppeteer，避免构造浏览器运行时和额外子进程依赖。
      const PuppeteerRunner = require('./puppeteer-runner');
      this.puppeteerRunner = new PuppeteerRunner();
    }
    this.instances = new Map();
    this._services = new Map();  // instanceId -> { stop, status }
    this._registerMediaProvider = options.registerMediaProvider || null;
    this._saveUserMedia = options.saveUserMedia || null;
    this._mediaProviderUnregisters = new Map();
    this._sendToDisplay = null;  // 由 setSendToDisplay() 注入
    this._generateTts = null;  // 由 server-app 注入统一的显示端优先 TTS 路由
    this._startWindowsTtsTask = options.startWindowsTtsTask || null;
    this._getTtsServiceUrl = options.getTtsServiceUrl || null;
    this._setTtsServiceUrl = options.setTtsServiceUrl || null;
    this._llmGatewayService = options.llmGatewayService || null;
    this._llmHttpHandlers = options.llmHttpHandlers || null;
    this._serverExecutionError = options.serverExecutionError || '当前节点不支持服务端任务执行';
    this._chatService = options.chatService || null;  // 由 server-app 注入全局聊天协议配置
    // 应用持有的runtime工厂共享上游TTS队列，任务不能另建同账号的独立额度。
    this._chat2apiRuntimeFactory = options.chat2apiRuntimeFactory || null;
    this._ensureTaskDependencies = options.ensureTaskDependencies || null;
    this._widgetActions = new Map();  // instanceId -> Map<action, handler>
    this._isRestoring = false;
    this._builtinServiceEnsures = new Map();
    this.maxInstances = options.maxInstances || 50;
    this.taskLinks = new Map();  // sourceInstanceId -> [{ taskName, instanceId }]
    this._pendingDisplayServices = [];  // [{ taskName, instanceId, task, params }] 待显示端连接后转发
    this._orphanedTasks = new Map();     // displayId -> [{ taskName, params, entryFile, ... }] 显示端断连后待重连恢复
    this._resolveTaskRoute = options.resolveTaskRoute || null;
    // 路由注册器只管理任务拥有的路由和待处理请求，不把 Express app 暴露给任务代码。
    // sendToDisplay 使用动态读取，确保构造阶段尚未注入显示端发送函数也可以安全初始化。
    this._taskRouteRegistry = options.taskRouteRegistry || new TaskRouteRegistry({
      sendToDisplay: (displayId, message) => this._sendToDisplay
        ? this._sendToDisplay(displayId, message) === true
        : false
    });
  }

  async init() {
    this.taskLinks = await this.taskIO.loadTaskLinks();
    console.log('[TaskManager] 已恢复 ' + this.taskLinks.size + ' 条任务链');
  }

  /** 任务定义控制依赖ID；准备阶段复用标准进度与日志，不能执行半下载的任务。 */
  async _prepareTaskDependencies(definition, instanceId = null) {
    const dependencies = definition?.dependencies || [];
    if (!dependencies.length) return;
    if (!this._ensureTaskDependencies) throw new Error('任务依赖准备服务不可用');
    await this._ensureTaskDependencies(dependencies, (progress) => {
      if (!instanceId || this.instances.get(instanceId)?.status === 'stopped') return;
      this.emit('progress', instanceId, '准备任务依赖', Math.floor((progress.percent || 0) * 0.4));
      if (progress.message) this.emit('log', instanceId, 'system', 'info', progress.message);
    });
  }

  _generateId() {
    return crypto.randomBytes(4).toString('hex');
  }

  /**
   * 注入 sendToDisplay / broadcastToDisplays 函数，供服务任务推送到显示端
   */
  setSendToDisplay(fn) {
    this._sendToDisplay = fn;
  }
  setBroadcastToDisplays(fn) {
    this._broadcastToDisplays = fn;
  }
  setGenerateTts(fn) {
    this._generateTts = fn;
  }

  /**
   * 直接执行一次内置任务，不创建任务实例、不写入任务历史，供语音等内部调用使用。
   * 控制端手动调用仍通过 submit/runInstance 走标准实例生命周期。
   */
  async runBuiltinOnce(builtinId, params = {}, extraContext = {}) {
    if (!builtinRegistry) throw new Error('内置任务模块不可用');
    const task = builtinRegistry.getTask(builtinId);
    if (!task) throw new Error('内置任务不存在: ' + builtinId);
    await this._prepareTaskDependencies(task);

    return builtinRegistry.run(builtinId, {
      ...extraContext,
      params,
      taskName: task.id,
      taskIO: this.taskIO,
      generateTTS: this._generateTts,
      sendToDisplay: this._sendToDisplay,
      broadcastToDisplays: this._broadcastToDisplays,
      chatService: extraContext.chatService || this._chatService,
      chat2apiRuntimeFactory: extraContext.chat2apiRuntimeFactory || this._chat2apiRuntimeFactory,
      startWindowsTtsTask: this._startWindowsTtsTask,
      getTtsServiceUrl: extraContext.getTtsServiceUrl || this._getTtsServiceUrl,
      setTtsServiceUrl: extraContext.setTtsServiceUrl || this._setTtsServiceUrl,
      llmGatewayService: extraContext.llmGatewayService || this._llmGatewayService,
      llmHttpHandlers: extraContext.llmHttpHandlers || this._llmHttpHandlers
    });
  }

  /**
   * 启动时恢复孤儿服务实例（上次崩溃/重启时 running 的实例）
   * 先创建 draft，再 runInstance() 启动
   * running 实例：立即 submit + runInstance 恢复
   * display_offline 实例：内存态（_orphanedTasks/this.instances）已随重启清空，
   *   按 displayId 回填孤儿表，等显示端重连后由 retryOrphanedTasks(displayId) 自动接管
   */
    async restoreAutoStartServices() {
    const taskList = await this.taskIO.listTasks().catch(() => []);
    this._isRestoring = true;
    for (const task of taskList) {
      for (const entry of (task.instances || [])) {
        if (entry.mode === 'service' && entry.status === 'running') {
          try {
            console.log('[TaskManager] 恢复服务实例:', entry.taskName, entry.instanceId);
            const isBuiltin = builtinRegistry && builtinRegistry.getTask(entry.taskName);
            await this.submit({
              ...entry, instanceId: entry.instanceId,
              taskType: isBuiltin ? 'builtin' : (entry.taskType || 'user'),
              builtinId: isBuiltin ? entry.taskName : null,
              entryFile: isBuiltin ? null : (entry.entryFile || 'service.js')
            }, { preserveTimestamp: true });
            await this.runInstance(entry.taskName, entry.instanceId);
          } catch (err) {
            console.error('[TaskManager] 服务恢复失败:', entry.taskName, err.message);
          }
        } else if (entry.mode === 'service' && entry.status === 'display_offline') {
          this._collectOfflineOrphan(entry);
        }
      }
    }
        this._isRestoring = false;
    }

    /**
     * 确保一个内置服务存在且正在运行。该入口供 offline 启动和后续系统服务使用，
     * 复用普通 submit/runInstance 生命周期，不另造一套任务实例或 HTTP 配置接口。
     */
    async ensureBuiltinServiceInstance(taskName, options = {}) {
        const existingEnsure = this._builtinServiceEnsures.get(taskName);
        if (existingEnsure) return existingEnsure;

        const ensurePromise = this._ensureBuiltinServiceInstance(taskName, options);
        this._builtinServiceEnsures.set(taskName, ensurePromise);
        try {
            return await ensurePromise;
        } finally {
            this._builtinServiceEnsures.delete(taskName);
        }
    }

    async _ensureBuiltinServiceInstance(taskName, options = {}) {
        if (!builtinRegistry) throw new Error('内置任务模块不可用');
        const builtinTask = builtinRegistry.getTask(taskName);
        if (!builtinTask) throw new Error('内置任务不存在: ' + taskName);
        const mode = options.mode || builtinTask.mode || 'one-shot';
        if (mode !== 'service') throw new Error(`内置任务不是服务任务: ${taskName}`);

        const target = options.target || builtinTask.target || 'server';
        const index = await this.taskIO.getIndex(taskName).catch(() => []);
        const running = index.find((entry) => entry.mode === 'service' && entry.status === 'running');
        if (running) {
            const ready = await this._waitForServiceInstance(taskName, running.instanceId);
            if (ready) return { taskName, instanceId: running.instanceId, status: 'running', created: false };
        }

        const draft = index.find((entry) => entry.mode === 'service' && ['draft', 'created'].includes(entry.status));
        const submitted = draft
            ? { taskName, instanceId: draft.instanceId, status: draft.status }
            : await this.submit({
                taskName,
                taskType: 'builtin',
                builtinId: taskName,
                target,
                mode: 'service',
                env: options.env || 'auto',
                params: options.params || {},
                files: []
            });
        const result = await this.runInstance(taskName, submitted.instanceId);
        const ready = await this._waitForServiceInstance(taskName, submitted.instanceId);
        if (ready) return { taskName, instanceId: submitted.instanceId, status: 'running', created: !draft };

        const current = await this.getInstanceStatus(taskName, submitted.instanceId);
        return {
            taskName,
            instanceId: submitted.instanceId,
            status: current?.status || result.status || 'failed',
            error: current?.error || result.error || '内置服务启动失败',
            created: !draft
        };
    }

    async _waitForServiceInstance(taskName, instanceId, timeoutMs = 5000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (this._services.has(instanceId)) return true;
            const instance = this.instances.get(instanceId);
            if (instance?.status === 'failed' || instance?.status === 'stopped') return false;
            const entry = await this.taskIO.getIndex(taskName).then((entries) =>
                entries.find((item) => item.instanceId === instanceId)
            ).catch(() => null);
            if (entry?.status === 'failed' || entry?.status === 'stopped') return false;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return this._services.has(instanceId);
    }

    _requiresServerProcess(task) {
        if (task.target === 'display' || task.target === 'subdisplay') return false;
        if (task.mode === 'service') return false;
        if (task.taskType === 'builtin') {
            const builtinTask = builtinRegistry?.getTask(task.builtinId || task.taskName);
            if (builtinTask?.execution === 'in-process') return false;
        }
        return true;
    }

  /**
   * 把磁盘上 display_offline 的服务实例回填进 _orphanedTasks（按 displayId 分组）
   * 与 handleDisplayDisconnect 的孤儿结构保持一致；同一 instanceId 去重，避免重连后重复恢复
   */
  _collectOfflineOrphan(entry) {
    if (!entry || entry.mode !== 'service' || entry.status !== 'display_offline') return;
    if (!entry.displayId) {
      console.warn('[TaskManager] display_offline 实例缺少 displayId，跳过恢复:', entry.taskName, entry.instanceId);
      return;
    }
    const orphan = {
      taskName: entry.taskName,
      instanceId: entry.instanceId,
      taskType: entry.taskType || 'user',
      mode: 'service',
      target: entry.target || 'display',
      displayId: entry.displayId,
      params: entry.params || {},
      env: entry.env || 'auto',
      entryFile: entry.entryFile || 'service.js'
    };
    const orphans = this._orphanedTasks.get(entry.displayId) || [];
    if (orphans.some(o => o.instanceId === entry.instanceId)) {
      console.log('[TaskManager] display_offline 实例已在孤儿表，跳过:', entry.taskName, entry.instanceId);
      return;
    }
    orphans.push(orphan);
    this._orphanedTasks.set(entry.displayId, orphans);
    console.log('[TaskManager] 恢复 display_offline 服务实例到孤儿表:', entry.taskName, entry.instanceId, 'displayId:', entry.displayId);
  }

  /** 执行 draft 实例（draft → pending → running → completed/failed） */
  async runInstance(taskName, instanceId) {
    if (this.taskIO.taskCodeCatalog?.isManaged(taskName)) this.taskIO.taskCodeCatalog.task(taskName);
    const idx = await this.taskIO.getIndex(taskName).catch(() => []);
    const entry = idx.find(e => e.instanceId === instanceId);
    if (!entry) return { success: false, error: '实例不存在' };
    if (entry.status !== 'draft' && entry.status !== 'created') {
      return { success: false, error: '实例状态必须是 draft: ' + entry.status };
    }

    let instance = this.instances.get(instanceId);
    if (!instance) {
      instance = { taskName, instanceId, status: entry.status, timestamp: entry.timestamp || Date.now() };
      this.instances.set(instanceId, instance);
    }

    // 从 index entry 重建 task 配置
    const task = {
      taskName: entry.taskName,
      instanceId,
      taskType: entry.taskType || 'user',
      builtinId: entry.builtinId || entry.taskName,
      target: entry.target || 'server',
      env: entry.env || 'auto',
      mode: entry.mode || 'one-shot',
      displayId: entry.displayId || null,
      routing: entry.routing || null,
      requiredCapabilities: entry.requiredCapabilities || [],
      entryFile: entry.entryFile || (entry.mode === 'service' ? 'service.js' : 'task.js'),
      params: entry.params || {},
      refs: entry.refs || {}
    };

    const route = this._resolveTaskRoute ? this._resolveTaskRoute(task) : null;
    if (route) {
      task.target = route.target;
      task.displayId = route.displayId || null;
      instance.routeTarget = route.target;
      instance.routeReason = route.reason;
      await this.taskIO.updateIndex(taskName, {
        instanceId,
        target: route.target,
        displayId: route.displayId || null,
        routeTarget: route.target,
        routeReason: route.reason,
        routeNodeId: route.nodeId || null
      });
    }

    instance.status = 'running';
    instance.target = task.target;
    instance.displayId = task.displayId || null;
    instance.mode = task.mode;
    instance.taskType = task.taskType;
    instance.params = task.params;
    instance.entryFile = task.entryFile;
    this.emit('progress', instanceId, 'running', 30);
    this.emit('log', instanceId, 'system', 'info', '开始执行, 目标: ' + task.target + ', 环境: ' + task.env);
    await this.taskIO.updateIndex(taskName, { instanceId, status: 'running' });

    const resolvedRefs = this.taskIO.resolveRefs(task.taskName, task.refs);
    const context = {
      taskName: task.taskName,
      instanceId,
      taskType: task.taskType,
      target: task.target,
      mode: task.mode,
      params: task.params,
      refs: resolvedRefs,
      workDir: this.taskIO._taskPath(task.taskName),
      taskIO: this.taskIO,
      chat2apiRuntimeFactory: this._chat2apiRuntimeFactory
    };

    // 内置一次性任务从任务目录读取上传文件，并以 Buffer 提供给任务模块；
    // 这样视觉任务可以把图片交给服务器路由，而不需要任务模块自行访问磁盘。
    if (task.taskType === 'builtin') {
      try {
        const taskFiles = await this.taskIO.readTaskFiles(task.taskName, null);
        context.files = {};
        for (const file of taskFiles) {
          if (file && file.name && file.data) {
            context.files[file.name] = Buffer.from(file.data, 'base64');
          }
        }
      } catch (error) {
        context.files = {};
        console.warn('[TaskManager] 读取内置任务文件失败:', task.taskName, error.message);
      }
    }

    try {
      if (this._serverExecutionDisabled && this._requiresServerProcess(task)) {
        throw new Error(this._serverExecutionError);
      }
      if (task.taskType === 'builtin') {
        await this._prepareTaskDependencies(builtinRegistry?.getTask(task.builtinId), instanceId);
        if (instance.status === 'stopped') return { taskName, instanceId, status: 'stopped' };
      }

      if (task.mode === 'service') {
        for (const [sid, svc] of this._services) {
          const sInst = this.instances.get(sid);
          if (svc.status === 'running' && this._isSameServiceScope(sInst, task)) {
            console.log('[TaskManager] 停止旧服务实例:', sid, 'taskName:', task.taskName);
            try { await svc.stop(); } catch (e) { }
            this._unregisterTaskRoutes(sid);
            this._services.delete(sid);
            this._widgetActions.delete(sid);
          }
        }

        // 显示端服务 → 转发到显示端执行
        if (task.target === 'display' || task.target === 'subdisplay') {
          instance.status = 'pending_forward';
          instance.targetInfo = { displayId: task.displayId };
          console.log('[TaskManager] 转发显示端服务, instanceId:', instanceId, 'displayId:', task.displayId);
          this._forwardToDisplay(task, instanceId, task.params);
          await this.taskIO.updateIndex(taskName, { instanceId, status: 'pending_forward' });
          if (this._isRestoring) return { taskName, instanceId, status: 'pending_forward' };
          instance._forwardTimeout = setTimeout(() => {
            const inst = this.instances.get(instanceId);
            if (inst && inst.status === 'pending_forward') {
              inst.status = 'failed';
              this.emit('log', instanceId, 'system', 'error', '转发超时: 显示端未响应');
              this.emit('progress', instanceId, 'failed', 0);
              this.emit('result', instanceId, { success: false, error: '显示端未响应' });
              this.taskIO.writeInstanceLog(task.taskName, instanceId, 'system', 'error', '转发超时: 显示端未响应');
              this.taskIO.updateIndex(task.taskName, { instanceId, status: 'failed', error: '显示端未响应' });
            }
          }, 30000);
          return { taskName, instanceId, status: 'pending_forward' };
        }

        this.emit('log', instanceId, 'system', 'info', '服务模式，在主进程运行');
        this._runServiceTask(task, instanceId, instance, context);
        return { taskName, instanceId, status: 'running' };
      }

      const usePuppeteer = (task.target === 'server' || !task.target) &&
        (task.env === 'webgl' || task.env === 'webgpu');

      if (task.taskType === 'builtin') {
        if (!builtinRegistry) throw new Error('内置任务模块不可用');

        const builtinCtx = {
          ...context,
          chatService: context.chatService || this._chatService,
          instanceId,
          taskName: task.taskName,
          taskIO: this.taskIO,
          generateTTS: this._generateTts,
          startWindowsTtsTask: this._startWindowsTtsTask,
          getTtsServiceUrl: context.getTtsServiceUrl || this._getTtsServiceUrl, 
          setTtsServiceUrl: context.setTtsServiceUrl || this._setTtsServiceUrl, 
          llmGatewayService: context.llmGatewayService || this._llmGatewayService,
          postStream: (data) => this.emit('stream', instanceId, data)
        };
        const result = await builtinRegistry.run(task.builtinId, builtinCtx);

        if (result && result.forwardTo === 'display') {
          instance.status = 'pending_forward';
          instance.targetInfo = { displayId: task.displayId };
          this.emit('progress', instanceId, 'forwarding', 50);
          this.emit('log', instanceId, 'system', 'info', '正在转发到显示端...');
          this._forwardToDisplay(task, instanceId, result.forwardParams);
          await this.taskIO.updateIndex(taskName, { instanceId, status: 'pending_forward' });
          return { taskName, instanceId, status: 'pending_forward' };
        }

        const currentBuiltin = this.instances.get(instanceId);
        if (!currentBuiltin || currentBuiltin.status === 'stopped') {
          console.log('[TaskManager] 实例已停止，忽略内置任务结果:', instanceId);
          return { taskName, instanceId, status: 'stopped' };
        }

        await this._handleResult(task, instanceId, instance, result);
        return { taskName, instanceId, status: instance.status };
      }

      if (task.target === 'display' || task.target === 'subdisplay') {
        instance.status = 'pending_forward';
        instance.targetInfo = { displayId: task.displayId };
        console.log('[TaskManager] 转发到显示端, instanceId:', instanceId, 'displayId:', task.displayId);
        this._forwardToDisplay(task, instanceId, task.params);
        await this.taskIO.updateIndex(taskName, { instanceId, status: 'pending_forward' });
        instance._forwardTimeout = setTimeout(() => {
          const inst = this.instances.get(instanceId);
          if (inst && inst.status === 'pending_forward') {
            inst.status = 'failed';
            this.emit('log', instanceId, 'system', 'error', '转发超时: 显示端未响应');
            this.emit('progress', instanceId, 'failed', 0);
            this.emit('result', instanceId, { success: false, error: '显示端未响应' });
            this.taskIO.writeInstanceLog(task.taskName, instanceId, 'system', 'error', '转发超时: 显示端未响应');
            this.taskIO.updateIndex(task.taskName, { instanceId, status: 'failed', error: '显示端未响应' });
          }
        }, 30000);
        return { taskName, instanceId, status: 'pending_forward' };
      }

      console.log('[TaskManager] 服务端执行, runner:', usePuppeteer ? 'puppeteer' : 'nodejs', 'instanceId:', instanceId);
      const runner = usePuppeteer ? this.puppeteerRunner : this.nodeRunner;
      if (!runner || typeof runner.run !== 'function') {
        throw new Error(this._serverExecutionError);
      }
      this._runServerTask(task, instanceId, instance, runner, context);
      return { taskName, instanceId, status: 'running' };

    } catch (err) {
      // 等待依赖期间停止实例时，后续下载错误不能把stopped重新覆盖成failed。
      if (instance?.status === 'stopped') return { taskName, instanceId, status: 'stopped' };
      if (instance) instance.status = 'failed';
      this.emit('log', instanceId, 'system', 'error', '执行异常: ' + err.message);
      this.emit('progress', instanceId, 'failed', 0);
      this.emit('result', instanceId, { success: false, error: err.message });
      await this.taskIO.updateIndex(task.taskName, { instanceId, status: 'failed', error: err.message });
      await this.taskIO.writeInstanceLog(task.taskName, instanceId, 'system', 'error', err.message);
      return { taskName, instanceId, status: 'failed', error: err.message };
    }
  }

  /** 重置已完成/失败/已停止的实例为 draft */
  async rerunInstance(taskName, instanceId) {
    const idx = await this.taskIO.getIndex(taskName).catch(() => []);
    const entry = idx.find(e => e.instanceId === instanceId);
    if (!entry) return { success: false, error: '实例不存在' };
    if (entry.status === 'draft') return { success: false, error: '草稿无需重置' };
    if (entry.status === 'pending' || entry.status === 'running' || entry.status === 'pending_forward') {
      return { success: false, error: '实例正在运行，无法重置' };
    }

    await this.taskIO.updateIndex(taskName, { instanceId, status: 'draft' });

    let instance = this.instances.get(instanceId);
    if (!instance) {
      instance = { taskName, instanceId, status: 'draft', timestamp: entry.timestamp || Date.now(), target: entry.target, mode: entry.mode, displayId: entry.displayId, env: entry.env, params: entry.params, entryFile: entry.entryFile };
      this.instances.set(instanceId, instance);
    } else {
      instance.status = 'draft';
    }

    this.emit('log', instanceId, 'system', 'info', '实例已重置为草稿，可编辑参数后再运行');
    return { taskName, instanceId, status: 'draft' };
  }

  /** 将任务转发到显示端执行 */
  async _forwardToDisplay(task, instanceId, forwardParams) {
    const isRestoring = this._isRestoring;
    let forwardFiles = task.files || [];
    if (this.taskIO.taskCodeCatalog?.isManaged(task.taskName) || forwardFiles.length === 0 && task.taskType === 'user' && task.entryFile) {
      forwardFiles = await this.taskIO.readTaskFiles(task.taskName, null);
    }

    const payload = {
      type: 'task:execute',
      payload: {
        taskName: task.taskName,
        instanceId,
        builtinId: task.builtinId || null,
        entryFile: task.entryFile,
        files: forwardFiles,
        ...(this.taskIO.taskCodeCatalog?.isManaged(task.taskName) ? {
          revision: this.taskIO.taskCodeCatalog.task(task.taskName).revision,
          taskCodeVersion: this.taskIO.taskCodeCatalog.context.version
        } : {}),
        params: forwardParams || task.params || {},
        env: task.env || 'auto',
        mode: task.mode || 'one-shot'
      }
    };

    const displayId = task.displayId;
    if (displayId && this._sendToDisplay) {
      console.log('[TaskManager] 转发 task:execute 到显示端', displayId, 'builtinId:', payload.payload.builtinId);
      const sent = this._sendToDisplay(displayId, payload);
      if (!sent) {
        if (isRestoring) {
          console.log('[TaskManager] 恢复期显示端未连接，加入待转发队列:', displayId, 'instanceId:', instanceId);
          this._pendingDisplayServices.push({ taskName: task.taskName, instanceId, task, params: forwardParams || task.params || {} });
          this.emit('log', instanceId, 'system', 'info', '显示端未连接，等待重试...');
        } else {
          console.error('[TaskManager] 转发失败: 显示端不在线', displayId);
          this.handleForwardResult(task.taskName, instanceId, {
            success: false, error: '显示端不在线或连接关闭: ' + displayId
          });
        }
      }
    }
  }

  retryPendingDisplayServices(displayId) {
    const pending = this._pendingDisplayServices;
    this._pendingDisplayServices = [];
    for (const p of pending) {
      if (p.task.displayId === displayId || !p.task.displayId) {
        console.log('[TaskManager] 重试转发显示端服务:', p.instanceId, '->', displayId);
        this._forwardToDisplay(p.task, p.instanceId, p.params);
      } else {
        this._pendingDisplayServices.push(p);
      }
    }
  }

  /** 处理来自控制端的 widget 动作 */
  async handleWidgetAction(instanceId, action, params) {
    const handlers = this._widgetActions.get(instanceId);
    if (handlers && handlers.has(action)) {
      try {
        return await handlers.get(action)(params || {});
      } catch (err) {
        return { success: false, error: err.message };
      }
    }
    return { success: false, error: '未知动作: ' + action };
  }

  /**
   * 让 HTTP 动态中间件复用任务路由注册器；返回 false 时由 Express 继续处理既有路由。
   */
  handleHttpRoute(req, res) {
    return this._taskRouteRegistry.handleRequest(req, res);
  }

  /**
   * 显示端任务启动后，通过 WebSocket 注册它实际能处理的 URL 路由。
   * 注册前必须校验任务实例确实绑定了当前 displayId，避免显示端越权占用其他实例的路由。
   */
  handleTaskRouteRegister(displayId, payload = {}) {
    const instanceId = String(payload.instanceId || '').trim();
    const instance = this.instances.get(instanceId);
    const targetDisplayId = instance?.targetInfo?.displayId || instance?.displayId || null;
    if (!instance || !['display', 'subdisplay'].includes(instance.target) || targetDisplayId !== displayId) {
      return { success: false, error: '任务路由实例与显示端不匹配' };
    }
    try {
      const registration = this._taskRouteRegistry.registerDisplayRoute({
        taskName: instance.taskName,
        instanceId,
        displayId,
        routeId: payload.routeId,
        method: payload.method,
        path: payload.path,
        params: instance.params || {}
      });
      return { success: true, routeId: registration.routeId };
    } catch (error) {
      return { success: false, error: error.message, code: error.code, statusCode: error.statusCode };
    }
  }

  handleTaskRouteUnregister(displayId, payload = {}) {
    const instanceId = String(payload.instanceId || '').trim();
    const instance = this.instances.get(instanceId);
    const targetDisplayId = instance?.targetInfo?.displayId || instance?.displayId || null;
    if (!instance || targetDisplayId !== displayId) {
      return { success: false, error: '任务路由实例与显示端不匹配' };
    }
    const removed = this._taskRouteRegistry.unregisterRoute(payload.routeId, instanceId);
    return { success: true, removed };
  }

  handleTaskRouteResponse(displayId, payload = {}) {
    return this._taskRouteRegistry.handleDisplayResponse(displayId, payload);
  }

  handleTaskRouteCancel(displayId, payload = {}) {
    return this._taskRouteRegistry.handleDisplayCancel(displayId, payload);
  }

  _registerServerTaskRoute(task, route = {}) {
    if (task.target !== 'server') {
      throw new Error('只有服务端任务可以在服务端进程直接注册路由');
    }
    const unregister = this._taskRouteRegistry.registerServerRoute({
      ...route,
      taskName: task.taskName,
      instanceId: task.instanceId,
      params: task.params || {}
    });
    return Promise.resolve(unregister);
  }

  _unregisterTaskRoutes(instanceId) {
    for (const unregister of this._mediaProviderUnregisters.get(instanceId) || []) { try { unregister(); } catch (error) { console.warn('[TaskManager] 媒体源注销失败:', error.message); } }
    this._mediaProviderUnregisters.delete(instanceId);
    return this._taskRouteRegistry.unregisterInstance(instanceId);
  }

  async submit(task, options = {}) {
    this.taskIO.assertTaskWritable(task.taskName, task.files || []);
    if (this.instances.size >= this.maxInstances) {
      throw new Error('超出最大实例数 (' + this.maxInstances + ')');
    }

    // 自动检测内置任务：如果任务名匹配内置注册表，修正 taskType/builtinId
    if (task.taskType !== 'builtin' && builtinRegistry) {
      const builtinTask = builtinRegistry.getTask(task.taskName);
      if (builtinTask) {
        console.log('[TaskManager] 自动检测为内置任务:', task.taskName);
        task.taskType = 'builtin';
        task.builtinId = task.taskName;
        delete task.entryFile;
      }
    }

    const instanceId = task.instanceId || this._generateId();
    const timestamp = options.preserveTimestamp && Number.isFinite(task.timestamp) && task.timestamp >= 0
      ? task.timestamp
      : Date.now();

    const instance = {
      taskName: task.taskName,
      instanceId,
      taskType: task.taskType || 'user',
      target: task.target || 'server',
      env: task.env || 'auto',
      mode: task.mode || 'one-shot',
      status: 'draft',
      timestamp
    };

    this.instances.set(instanceId, instance);
    console.log('[TaskManager] submit:', task.taskName, 'type:', task.taskType, 'target:', task.target, 'instanceId:', instanceId);

    this.emit('progress', instanceId, 'preparing', 10);
    this.emit('log', instanceId, 'system', 'info', '正在准备文件...');

    await this.taskIO.saveTaskFiles(task.taskName, task.files || []);
    await this.taskIO.createInstanceDir(task.taskName, instanceId);
    await this.taskIO.updateIndex(task.taskName, {
      instanceId, taskName: task.taskName, status: 'draft', timestamp,
      target: task.target || 'server', env: task.env, mode: task.mode,
      displayId: task.displayId, params: task.params || {},
      routing: task.routing || null,
      requiredCapabilities: task.requiredCapabilities || [],
      taskType: task.taskType || 'user',
      builtinId: task.builtinId || null,
      entryFile: task.entryFile || null
    });

    this.emit('log', instanceId, 'system', 'info', '草稿已创建，可编辑参数后再运行');

    return { taskName: task.taskName, instanceId, status: 'draft' };
  }

  async _handleResult(task, instanceId, instance, result) {
    if (result && result.logs) {
      for (const log of result.logs) {
        this.emit('log', instanceId, log.stream, log.level, log.message);
        await this.taskIO.writeInstanceLog(task.taskName, instanceId, log.stream, log.level, log.message);
      }
    }

    if (result && result.success !== false) {
      instance.status = 'completed';
      this.emit('log', instanceId, 'system', 'info', '执行完成');
      this.emit('progress', instanceId, 'completed', 100);
      this.emit('result', instanceId, { success: true, data: result.data || {}, metrics: result.metrics || {} });
      await this.taskIO.updateIndex(task.taskName, { instanceId, status: 'completed', completedAt: Date.now() });
    } else {
      instance.status = 'failed';
      const errMsg = result ? result.error : '未知错误';
      this.emit('log', instanceId, 'system', 'error', '执行失败: ' + errMsg);
      this.emit('progress', instanceId, 'failed', 0);
      this.emit('result', instanceId, { success: false, error: errMsg, stack: result ? result.stack : null, metrics: result.metrics || {} });
      await this.taskIO.updateIndex(task.taskName, { instanceId, status: 'failed', error: errMsg });
    }
  }

  /**
   * 异步执行服务端任务，不阻塞调用者（WebSocket 消息处理）
   * 执行结果通过 this.emit('progress'/'log'/'result') 广播到控制端
   */
  async _runServerTask(task, instanceId, instance, runner, context) {
    try {
      const result = await runner.run({
        entryFile: task.entryFile,
        codeDir: path.dirname(this.taskIO.resolveCodePath(task.taskName, task.entryFile)),
        entryPath: this.taskIO.resolveCodePath(task.taskName, task.entryFile),
        workDir: this.taskIO._taskPath(task.taskName),
        context,
        instanceId,
        timeout: task.timeout || 30000
      });
      // 检查实例是否已被 stopInstance 终止
      const current = this.instances.get(instanceId);
      if (!current || current.status === 'stopped') {
        console.log('[TaskManager] 实例已停止，忽略结果:', instanceId);
        return;
      }
      await this._handleResult(task, instanceId, instance, result);
      await this.taskIO.updateLatestLink(task.taskName, instanceId);
      await this.taskIO.cleanupOldInstances(task.taskName, this.maxInstances);
    } catch (err) {
      const current = this.instances.get(instanceId);
      if (!current || current.status === 'stopped') return;
      instance.status = 'failed';
      this.emit('log', instanceId, 'system', 'error', '执行异常: ' + err.message);
      this.emit('progress', instanceId, 'failed', 0);
      this.emit('result', instanceId, { success: false, error: err.message });
      try {
        await this.taskIO.updateIndex(task.taskName, { instanceId, status: 'failed', error: err.message });
        await this.taskIO.writeInstanceLog(task.taskName, instanceId, 'system', 'error', err.message);
      } catch (ioErr) {
        console.error('[TaskManager] 结果写入失败:', ioErr.message);
      }
    }
  }

  async stopInstance(taskName, instanceId) {
    const instance = this.instances.get(instanceId);
    if (!instance) {
      const idx = await this.taskIO.getIndex(taskName).catch(() => []);
      const entry = idx.find(e => e.instanceId === instanceId);
      if (entry) {
        this._unregisterTaskRoutes(instanceId);
        this.emit('log', instanceId, 'system', 'info', '服务已停止');
        await this.taskIO.updateIndex(taskName, { instanceId, status: 'stopped' });
        return { success: true };
      }
      return { success: false, error: '实例不存在' };
    }

    // display_offline：服务已断开，直接标记停止
    if (instance.status === 'display_offline') {
      this._unregisterTaskRoutes(instanceId);
      instance.status = 'stopped';
      instance.stage = 'stopped';
      this.emit('log', instanceId, 'system', 'info', '服务已停止');
      this.emit('progress', instanceId, 'stopped', 0);
      await this.taskIO.updateIndex(taskName, { instanceId, status: 'stopped' });
      return { success: true };
    }

    // 服务任务：调控制器的 stop()
    const svc = this._services.get(instanceId);
    if (svc) {
      try {
        if (svc.status === 'running') await svc.stop();
      } catch (err) {
        // 保留控制器供后续重试，避免停止失败时遗留资源却报告成功。
        this.emit('log', instanceId, 'system', 'error', '服务停止失败，请重试');
        return { success: false, error: '服务停止失败，请重试' };
      }
      this._services.delete(instanceId);
      this._widgetActions.delete(instanceId);
      this._unregisterTaskRoutes(instanceId);
      instance.status = 'stopped';
      instance.stage = 'stopped';

      this.emit('log', instanceId, 'system', 'info', '服务已停止');
      this.emit('progress', instanceId, 'stopped', 0);
      await this.taskIO.updateIndex(taskName, { instanceId, status: 'stopped' });
      return { success: true };
    }

    // 一次性/转发任务：kill 子进程
    if (typeof this.nodeRunner?.kill === 'function') {
      this.nodeRunner.kill(instanceId);
    }
    this._unregisterTaskRoutes(instanceId);
    instance.status = 'stopped';
    await this.taskIO.updateIndex(taskName, { instanceId, status: 'stopped' });
    await this.taskIO.writeInstanceLog(taskName, instanceId, 'system', 'info', '已停止执行');
    this.emit('log', instanceId, 'system', 'info', '已停止执行');
    return { success: true };
  }

  /**
   * 在主进程运行服务任务（内置或用户上传），返回控制器
   */
  async _runServiceTask(task, instanceId, instance, context) {
    try {
      let controller;
      const browserMedia = require('../media/browser-media-registry').browserMedia;
      // 媒体来源按需启动同一个内置服务，复用普通任务生命周期和并发保护。
      const taskBrowserMedia = { ...browserMedia, ensure: async () => {
        if (browserMedia.status().running) return;
        const result = await this.ensureBuiltinServiceInstance('browser.media');
        if (result.status !== 'running' || !browserMedia.status().running) throw new Error(result.error || '浏览器媒体任务启动失败');
      } };

      if (task.taskType === 'builtin') {
        if (!builtinRegistry) throw new Error('内置任务模块不可用');
        if (task.files && task.files.length > 0) {
          context.files = {};
          for (const f of task.files) {
            if (f.data) context.files[f.name] = Buffer.from(f.data, 'base64');
          }
        }
        // 注册 widget 动作处理
        const actionHandlers = new Map();
        this._widgetActions.set(instanceId, actionHandlers);

        const result = await builtinRegistry.run(task.builtinId, {
          ...context, instanceId, taskName: task.taskName, taskIO: this.taskIO,
          startWindowsTtsTask: this._startWindowsTtsTask,
          chatService: context.chatService || this._chatService,
          llmGatewayService: context.llmGatewayService || this._llmGatewayService,
          llmHttpHandlers: context.llmHttpHandlers || this._llmHttpHandlers,
          sendToDisplay: this._sendToDisplay,
          broadcastToDisplays: this._broadcastToDisplays,
          generateTTS: this._generateTts,
          postWidgetUpdate: (data) => this.emit('widgetUpdate', instanceId, data),
          postStream: (data) => this.emit('stream', instanceId, data),
          browserMedia: taskBrowserMedia,
          saveUserMedia: this._saveUserMedia,
          onWidgetAction: (action, handler) => actionHandlers.set(action, handler),
          registerRoute: (route) => this._registerServerTaskRoute(task, route),
          sendProgress: (progressData) => {
            this.emit('progress', instanceId, 'running', progressData);
          }
        });
        if (!result || result.type !== 'service' || !result.stop) {
          throw new Error('内置任务未返回服务控制器 (type: service + stop())');
        }
        controller = { stop: result.stop.bind(result), status: 'running' };
      } else {
        // 用户上传服务：require() 加载，清理缓存支持重新上传
        const entryFile = task.entryFile || 'service.js';
        const servicePath = this.taskIO.resolveCodePath(task.taskName, entryFile);
        if (!require('fs').existsSync(servicePath)) {
          throw new Error('服务入口文件不存在: ' + entryFile);
        }
        delete require.cache[require.resolve(servicePath)];
        const mod = require(servicePath);
        const run = typeof mod === 'function' ? mod : mod.run;
        if (typeof run !== 'function') throw new Error('服务模块未导出 run 函数');

        // 用户服务与内置服务共用实例级 widget 动作表，避免不同实例的控制端操作串线。
        const actionHandlers = new Map();
        this._widgetActions.set(instanceId, actionHandlers);
        const serviceContext = {
          taskName: task.taskName,
          instanceId,
          taskType: task.taskType,
          target: task.target,
          mode: task.mode,
          params: task.params || {},
          refs: this.taskIO.resolveRefs(task.taskName, task.refs || {}),
          workDir: this.taskIO._taskPath(task.taskName),
          taskIO: this.taskIO,
          registerRoute: (route) => this._registerServerTaskRoute(task, route),
          registerMediaProvider: (definition) => {
            if (!this._registerMediaProvider) throw new Error('任务媒体源功能不可用');
            const unregister = this._registerMediaProvider(instanceId, { ...definition, defaultConfig: { ...(task.params || {}), ...(definition.defaultConfig || {}) } });
            const registrations = this._mediaProviderUnregisters.get(instanceId) || [];
            registrations.push(unregister); this._mediaProviderUnregisters.set(instanceId, registrations);
            return unregister;
          },
          browserMedia: taskBrowserMedia,
          postWidgetUpdate: (data) => this.emit('widgetUpdate', instanceId, data),
          onWidgetAction: (action, handler) => actionHandlers.set(action, handler),
          postStream: (data) => this.emit('stream', instanceId, data),
          sendToDisplay: this._sendToDisplay,
          broadcastToDisplays: this._broadcastToDisplays,
          generateTTS: this._generateTts,
          getTtsServiceUrl: this._getTtsServiceUrl,
          setTtsServiceUrl: this._setTtsServiceUrl,
          llmGatewayService: this._llmGatewayService,
          llmHttpHandlers: this._llmHttpHandlers,
          chatService: this._chatService,
          log: (msg) => this.emit('log', instanceId, 'service', 'info', msg),
          sendProgress: (progressData) => {
            this.emit('progress', instanceId, 'running', progressData);
          }
        };
        const result = await run(serviceContext);
        // 启动期间若已停止或删除，立即回收晚到的注册，不能复活已停止的媒体源。
        if (instance.status === 'stopped' || this.instances.get(instanceId) !== instance) {
          if (typeof result?.stop === 'function') await result.stop();
          this._unregisterTaskRoutes(instanceId);
          return;
        }
        if (!result || typeof result.stop !== 'function') {
          throw new Error('用户服务未返回 stop 方法');
        }
        controller = { stop: result.stop.bind(result), status: 'running' };
      }

      this._services.set(instanceId, controller);
      instance.status = 'running';
      instance.stage = 'running';
      instance.progress = 100;
      this.emit('progress', instanceId, 'running', 100);
    } catch (err) {
      this._unregisterTaskRoutes(instanceId);
      // 服务启动失败后不保留已注册的控制端动作，避免下一次重试复用失效 handler。
      this._widgetActions.delete(instanceId);
      instance.status = 'failed';
      this.emit('log', instanceId, 'system', 'error', '服务启动失败: ' + err.message);
      this.emit('progress', instanceId, 'failed', 0);
      this.emit('result', instanceId, { success: false, error: err.message });
      await this.taskIO.updateIndex(task.taskName, { instanceId, status: 'failed', error: err.message });
    }
  }

  async handleForwardResult(taskName, instanceId, result) {
    console.log('[TaskManager] handleForwardResult:', instanceId, '成功:', result.success, 'error:', result.error || 'none');
    const instance = this.instances.get(instanceId);
    if (!instance) return { success: false, error: '实例不存在' };
    const task = { taskName: instance.taskName };

    // 显示端服务：转发成功代表服务已在显示端启动，保持 running 状态
    const idx = await this.taskIO.getIndex(taskName).catch(() => []);
    const entry = idx.find(e => e.instanceId === instanceId);
    const isDisplayService = entry && entry.mode === 'service' &&
      (entry.target === 'display' || entry.target === 'subdisplay');

    // 服务已被 stopInstance 标记为 stopped，忽略后续 result
    if (isDisplayService && entry.status === 'stopped') {
      return { success: true };
    }

    if (isDisplayService && result.success !== false) {
      instance.status = 'running';
      instance.stage = 'running';
      instance.progress = 100;
      this.emit('progress', instanceId, 'running', 100);
      this.emit('log', instanceId, 'system', 'info', '显示端服务已启动');
      await this.taskIO.updateIndex(taskName, { instanceId, status: 'running' });

      // 注册到 _services，使 stopInstance 能正常停止服务
      this._services.set(instanceId, {
        status: 'running',
        stop: async () => {
          if (this._sendToDisplay && instance.targetInfo && instance.targetInfo.displayId) {
            this._sendToDisplay(instance.targetInfo.displayId, {
              type: 'task:stop',
              instanceId
            });
          }
        }
      });
      return { success: true };
    }

    if (isDisplayService && result.success === false) {
      this._unregisterTaskRoutes(instanceId);
    }

    await this._handleResult(task, instanceId, instance, {
      success: result.success,
      error: result.error,
      data: result.outputFiles ? { outputFiles: result.outputFiles } : undefined,
      metrics: result.metrics
    });

    // 持久化显示端返回的输出文件
    if (result.outputFiles && Array.isArray(result.outputFiles) && result.outputFiles.length > 0) {
      try {
        await this.taskIO.saveOutputFiles(taskName, instanceId, result.outputFiles);
      } catch (e) {
        console.error('[TaskManager] 保存输出文件失败:', e.message);
      }
    }

    // 清除转发超时
    if (instance && instance._forwardTimeout) {
      clearTimeout(instance._forwardTimeout);
      instance._forwardTimeout = null;
    }
    await this.taskIO.updateLatestLink(task.taskName, instanceId);
    await this.taskIO.cleanupOldInstances(task.taskName, this.maxInstances);
    return { success: true };
  }

  getInstance(instanceId) {
    return this.instances.get(instanceId) || null;
  }

  async getInstanceStatus(taskName, instanceId) {
    if (instanceId) {
      // 先查内存
      const inst = this.instances.get(instanceId);
      if (inst) return inst;
      // 再查索引
      const idx = await this.taskIO.getIndex(taskName);
      return idx.find(e => e.instanceId === instanceId) || null;
    }
    // 没有 instanceId，返回最新
    const idx = await this.taskIO.getIndex(taskName);
    if (idx.length > 0) {
      const sorted = [...idx].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      return sorted[0];
    }
    return null;
  }

  async listTasks() {
    const taskList = await this.taskIO.listTasks();
    // 合并内存中实例的最新状态
    for (const task of taskList) {
      for (const inst of task.instances) {
        const memInst = this.instances.get(inst.instanceId);
        if (memInst) {
          inst.status = memInst.status;
          inst.stage = memInst.stage;
          inst.progress = memInst.progress;
          inst.target = memInst.target;
        }
      }
      // 按时间降序排列实例
      task.instances.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }
    return taskList;
  }

  async getInstanceLog(taskName, instanceId) {
    const content = await this.taskIO.readInstanceLog(taskName, instanceId);
    if (content == null) {
      // 尝试从内存获取日志
      const memInst = this.instances.get(instanceId);
      if (memInst && memInst.logs && memInst.logs.length > 0) {
        return memInst.logs.map(l => {
          const time = l.time ? new Date(l.time).toISOString() : new Date().toISOString();
          return '[' + time + '] [' + (l.stream || 'stdout') + '][' + (l.level || 'info') + '] ' + l.message;
        }).join('\n');
      }
      return '';
    }
    return content;
  }

  async clearInstanceLogs(taskName, instanceId) {
    await this.taskIO.clearInstanceLog(taskName, instanceId);
    const inst = this.instances.get(instanceId);
    if (inst) inst.logs = [];
    return { success: true };
  }

  async deleteInstance(taskName, instanceId) {
    // 清理内存中的实例
    this._unregisterTaskRoutes(instanceId);
    this._services.delete(instanceId);
    this._widgetActions.delete(instanceId);
    this.instances.delete(instanceId);
    try {
      if (typeof this.nodeRunner?.kill === 'function') this.nodeRunner.kill(instanceId);
    } catch (e) {}
    return this.taskIO.deleteInstance(taskName, instanceId);
  }

  async deleteTask(taskName) {
    this.taskIO.assertTaskWritable(taskName);
    // 清除此任务在内存中的所有实例
    for (const [id, inst] of this.instances) {
      if (inst.taskName === taskName) {
        this._unregisterTaskRoutes(id);
        this._services.delete(id);
        this._widgetActions.delete(id);
        try {
          if (typeof this.nodeRunner?.kill === 'function') this.nodeRunner.kill(id);
        } catch (e) {}
        this.instances.delete(id);
      }
    }
    return this.taskIO.deleteTask(taskName);
  }

  async updateTask(taskName, updates = {}) {
    this.taskIO.assertTaskWritable(taskName, updates.files || []);
    const toReplace = (updates.files || []).filter(f => f.action === 'replace' || !f.action);
    const toDelete = (updates.files || []).filter(f => f.action === 'delete').map(f => f.name);

    if (toDelete.length > 0) {
      await this.taskIO.deleteTaskFiles(taskName, toDelete);
    }
    if (toReplace.length > 0) {
      await this.taskIO.saveTaskFiles(taskName, toReplace);
    }
    return { success: true };
  }

  /**
   * 任务链绑定：source 的输出（progress.data）自动路由到下游任务
   */
  async linkTasks(sourceInstanceId, targetTaskName, targetInstanceId) {
    if (!this.taskLinks.has(sourceInstanceId)) {
      this.taskLinks.set(sourceInstanceId, []);
    }
    const targets = this.taskLinks.get(sourceInstanceId);
    const alreadyLinked = targets.some(target =>
      target.taskName === targetTaskName && target.instanceId === targetInstanceId
    );
    if (!alreadyLinked) {
      targets.push({
        taskName: targetTaskName,
        instanceId: targetInstanceId
      });
    }
    console.log('[TaskManager] 任务链绑定:', sourceInstanceId, '->', targetTaskName + '/' + targetInstanceId);
    await this.taskIO.saveTaskLinks(this.taskLinks);
  }

  /**
   * 判断两个服务实例是否占用同一个运行范围。
   * 服务端服务继续按任务名和 target 单实例运行；显示端服务还必须比较 displayId，
   * 否则启动第二个显示端的同名 render-display 会误停止第一个显示端的覆盖层。
   */
  _isSameServiceScope(existingInstance, task) {
    if (!existingInstance || existingInstance.taskName !== task.taskName || existingInstance.target !== task.target) {
      return false;
    }
    const isDisplayTarget = task.target === 'display' || task.target === 'subdisplay';
    if (!isDisplayTarget) return true;
    const existingDisplayId = (existingInstance.targetInfo && existingInstance.targetInfo.displayId) ||
      existingInstance.displayId || null;
    return existingDisplayId === (task.displayId || null);
  }

  /**
   * 解除任务链绑定
   */
  async unlinkTasks(sourceInstanceId, targetInstanceId) {
    if (!this.taskLinks.has(sourceInstanceId)) return;
    const currentLinks = await this.getTaskLinks();
    const removedLinks = currentLinks.filter(link =>
      link.sourceInstanceId === sourceInstanceId &&
      (!targetInstanceId || link.targetInstanceId === targetInstanceId)
    );
    if (targetInstanceId) {
      const list = this.taskLinks.get(sourceInstanceId);
      this.taskLinks.set(sourceInstanceId, list.filter(l => l.instanceId !== targetInstanceId));
      if (this.taskLinks.get(sourceInstanceId).length === 0) {
        this.taskLinks.delete(sourceInstanceId);
      }
    } else {
      this.taskLinks.delete(sourceInstanceId);
    }
    await this.taskIO.saveTaskLinks(this.taskLinks);

    // 多来源共用同一 render-display 时，只清理被解除来源的显示端子条目，不能停止整个目标任务。
    for (const link of removedLinks) {
      if (link.targetTaskName !== 'render-display' || !link.targetDisplayId || !this._sendToDisplay) continue;
      this._sendToDisplay(link.targetDisplayId, {
        type: 'task:renderUpdate',
        instanceId: link.targetInstanceId,
        sourceInstanceId,
        data: { _stop: true, _sourceInstanceId: sourceInstanceId }
      });
    }
  }

  /**
   * 返回控制端链接面板使用的规范化链接。
   *
   * 链接文件会跨越任务实例的生命周期保留，历史上可能包含已经清理的实例或重复记录。
   * 这里每次查询都以任务索引为准过滤并去重，避免把失效目标暴露给控制端，也不改变高频
   * progress 路由的数据结构。
   */
  async getTaskLinks() {
    const tasks = await this.listTasks();
    const instanceMap = new Map();
    for (const task of tasks) {
      for (const entry of (task.instances || [])) {
        if (!entry.instanceId) continue;
        instanceMap.set(entry.instanceId, { taskName: task.taskName, entry });
      }
    }

    const links = [];
    const seen = new Set();
    for (const [sourceInstanceId, targets] of this.taskLinks) {
      const source = instanceMap.get(sourceInstanceId);
      if (!source) continue;
      for (const target of (Array.isArray(targets) ? targets : [])) {
        const targetInfo = instanceMap.get(target.instanceId);
        if (!targetInfo || targetInfo.taskName !== target.taskName) continue;
        const linkKey = sourceInstanceId + ':' + target.taskName + ':' + target.instanceId;
        if (seen.has(linkKey)) continue;
        seen.add(linkKey);
        const targetParams = targetInfo.entry.params || {};
        links.push({
          sourceTaskName: source.taskName,
          sourceInstanceId,
          targetTaskName: target.taskName,
          targetInstanceId: target.instanceId,
          targetDisplayId: targetInfo.entry.displayId || targetParams.targetDisplay || targetParams._displayId || null,
          targetStatus: targetInfo.entry.status || 'unknown'
        });
      }
    }
    return links;
  }

  /**
   * 显示端断开连接时，清理该显示端上运行中的任务
   * 防止控制端显示"运行中"但实际已无法继续执行
   * 服务模式任务标记为 display_offline（语义：待重连恢复）
   * 一次性任务直接标记为 failed
   */
  async handleDisplayDisconnect(displayId) {
    // 先释放 URL 路由和 pending HTTP 请求，再进入既有服务孤儿恢复流程。
    this._taskRouteRegistry.unregisterDisplay(displayId);
    const stopped = [];
    // 第一遍同步收集孤儿任务信息（先设置 _orphanedTasks 避免重连竞争）
    const orphans = [];
    for (const [instanceId, instance] of this.instances) {
      if (instance.targetInfo && instance.targetInfo.displayId === displayId &&
          (instance.status === 'running' || instance.status === 'pending_forward')) {
        if (instance.mode === 'service') {
          orphans.push({
            taskName: instance.taskName,
            instanceId,
            taskType: instance.taskType || 'user',
            mode: 'service',
            target: instance.target || 'display',
            displayId,
            params: instance.params || {},
            env: instance.env || 'auto',
            entryFile: instance.entryFile || 'service.js'
          });
        }
      }
    }
    if (orphans.length > 0) {
      this._orphanedTasks.set(displayId, orphans);
      console.log('[TaskManager] 显示端断开，记录待恢复服务:', displayId, orphans.map(o => o.taskName).join(', '));
    }
    // 第二遍异步更新状态
    for (const [instanceId, instance] of this.instances) {
      if (instance.targetInfo && instance.targetInfo.displayId === displayId &&
          (instance.status === 'running' || instance.status === 'pending_forward')) {
        if (instance._forwardTimeout) {
          clearTimeout(instance._forwardTimeout);
          instance._forwardTimeout = null;
        }
        if (instance.mode === 'service') {
          instance.status = 'display_offline';
          instance.stage = 'display_offline';
          this.emit('log', instanceId, 'system', 'warn', '显示端已断开，服务暂停，待重连后自动恢复');
          this.emit('progress', instanceId, 'display_offline', { status: 'display_offline' });
          this._services.delete(instanceId);
          this._widgetActions.delete(instanceId);
          await this.taskIO.updateIndex(instance.taskName, { instanceId, status: 'display_offline', error: '显示端已断开连接' });
          await this.taskIO.writeInstanceLog(instance.taskName, instanceId, 'system', 'warn', '显示端已断开，服务暂停，待重连后自动恢复');
        } else {
          instance.status = 'failed';
          instance.stage = 'failed';
          this.emit('log', instanceId, 'system', 'warn', '显示端已断开，任务终止');
          this.emit('progress', instanceId, 'failed', 0);
          this.emit('result', instanceId, { success: false, error: '显示端已断开连接' });
          this._services.delete(instanceId);
          this._widgetActions.delete(instanceId);
          await this.taskIO.updateIndex(instance.taskName, { instanceId, status: 'failed', error: '显示端已断开连接' });
          await this.taskIO.writeInstanceLog(instance.taskName, instanceId, 'system', 'warn', '显示端已断开，任务终止');
        }
        stopped.push(instanceId);
      }
    }
    if (stopped.length > 0) {
      console.log('[TaskManager] 显示端断开清理:', displayId, '已停止实例:', stopped.join(', '));
    }
    return stopped;
  }

  /**
   * 显示端重连后，自动恢复之前因断连而中止的服务任务
   * 复用原实例（rerunInstance → runInstance），保持 instanceId 不变
   */
  async retryOrphanedTasks(displayId) {
    const orphans = this._orphanedTasks.get(displayId);
    if (!orphans || orphans.length === 0) return [];
    this._orphanedTasks.delete(displayId);
    const restored = [];
    for (const o of orphans) {
      if (!o.instanceId) continue;
      try {
        console.log('[TaskManager] 恢复孤儿服务:', o.taskName, o.instanceId, '->', displayId);
        await this.rerunInstance(o.taskName, o.instanceId);
        await this.runInstance(o.taskName, o.instanceId);
        restored.push({ taskName: o.taskName, instanceId: o.instanceId, status: 'restored' });
      } catch (err) {
        console.error('[TaskManager] 恢复孤儿服务失败:', o.taskName, err.message);
      }
    }
    return restored;
  }

  /**
   * 显示端重连后，扫描 this.instances 中残留的 running/pending_forward 实例
   * 直接重新转发到显示端，不创建新实例
   */
  async reforwardStaleDisplayTasks(displayId) {
    const refwd = [];
    for (const [instanceId, instance] of this.instances) {
      if (instance.targetInfo && instance.targetInfo.displayId === displayId &&
          (instance.status === 'running' || instance.status === 'pending_forward' || instance.status === 'display_offline')) {
        try {
          const payload = {
            type: 'task:execute',
            payload: {
              taskName: instance.taskName,
              instanceId,
              builtinId: instance.builtinId || null,
              entryFile: instance.entryFile || 'task.js',
              files: await this.taskIO.readTaskFiles(instance.taskName, null),
              params: instance.params || {},
              env: instance.env || 'auto'
            }
          };
          if (this._sendToDisplay) {
            const sent = this._sendToDisplay(displayId, payload);
            if (sent) {
              console.log('[TaskManager] 重发残留实例到显示端:', instanceId, '->', displayId);
              refwd.push(instanceId);
            }
          }
        } catch (err) {
          console.error('[TaskManager] 重发残留实例失败:', instanceId, err.message);
        }
      }
    }
    return refwd;
  }

  async destroy() {
    // 终止所有运行中的 child process
    if (this.nodeRunner && this.nodeRunner._children) {
      for (const [id, child] of this.nodeRunner._children) {
        child.kill('SIGKILL');
      }
      this.nodeRunner._children.clear();
    }
    // 关闭 Puppeteer browser
    if (this.puppeteerRunner && this.puppeteerRunner.close) {
      await this.puppeteerRunner.close();
    }
    this._taskRouteRegistry.destroy();
    this._builtinServiceEnsures.clear();
    this._services.clear();
    this._widgetActions.clear();
    this.removeAllListeners();
    this.instances.clear();
  }
}

module.exports = TaskManager;
