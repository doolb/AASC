# 服务端LLM与媒体索引搜索伪代码

状态：2026-12-04实现及正式服务验收完成，以下为当前代码契约。

#skill: ai-code-translation

目标：沿用已确认的src目录、Node.js及浏览器JavaScript，不新增平台根目录；测试伪代码统一放在本文件自测章节。

## 已有声明

```text
llm.desktopGpuEnabled
startDesktopLlmExecutor、DesktopLlmExecutor.start/destroy
LlmGatewayService.acquireLocalExecutor/releaseLocalExecutor
LlmGatewayService.handleDisplayDisconnect、LlmRouter.getCandidates
MediaLibraryManager.getLibrary/listLibraries/list/saveConfig
MediaLibraryManager.search/mediaIndex、MediaLibrarySearch、MediaLibraryIndex
LocalProvider.getBasePath、HttpProvider.getPublicUrl
voice-command-app-service.searchMediaFiles/searchInLibrary
media.library.add/update、requestRemoteMediaLibrary
```

## 新增定义

```text
ServerLlmConfig { enabled, supported, state, error, requestId }
MediaLibrarySearchConfig { rootPath }
MediaRootMapping { webPrefix, realRoot }
MediaIndexState { root, databasePath, updatedAt, state, error }
MediaSearchRequest { libraryId, keyword, path, limit, signal }
MediaSearchResult { items, method, truncated, error }
LocatedMediaFile { absolutePath, relativePath, libraryId }
```

## 服务端LLM开关

```text
LLM配置缺省、启动回退、未收权威值的页面状态 → enabled=false
已有显式持久值 → 读取权威值；本机从旧true切到关闭 → 复用配置消息保存false
控制端type、enabled → 校验控制权限与布尔值 → 保存llm.desktopGpuEnabled
保存成功、权威配置 → 全部控制端同步；连接初始化 → 补发当前配置
保存失败、旧权威配置 → 回传错误 → 页面回退
关闭、本机执行器 → 先撤销候选资格 → 取消本机在途与排队请求 → 释放GPU进程
关闭代次、旧加载回调或恢复定时器 → 校验已失效 → 不注册ready
启用、非Android、网关使用者存在、尚无有效执行器 → 启动一次 → 实际ready后加入候选
启用但无网关使用者 → 等待已有任务生命周期按需启动
新的LLM请求 → 现有网关及候选筛选 → 本机或其他就绪设备
本机关闭导致已开始请求失败 → 明确错误 → 不自动重播
网关使用计数、localExecutorEnabled → 首次使用且启用时启动 → 最后使用者退出时停止
配置关闭/重新启用 → 更新localExecutorEnabled但保留使用计数 → 不重复创建执行器
```

## 媒体搜索及HTTP根目录

```text
HTTP库添加/编辑、可选rootPath → 所属节点校验与规范化 → 沿用库配置持久化与权威回传
未填写rootPath → 保持HTTP原有目录列表行为
媒体库页面或语音点播、关键词 → 同一MediaLibraryManager搜索入口
所属节点、本地库basePath或HTTP库rootPath → 解析实际可读根目录
HTTP根目录、目录符号链接 → 有界收集网页前缀与真实目录映射 → 拒绝映射环
本机URL=http://192.168.1.39、rootPath=/srv/http、mnt→/mnt → 实际/mnt/aa/a.mp4 → 库内/mnt/aa/a.mp4
明确的媒体索引建立/刷新操作、所选真实目录 → 应用缓存临时DB → updatedb仅索引所选目录
应用独立裁剪配置 → 不继承系统排除/mnt的规则 → 不修改系统配置或数据库
私有updatedb → -l 0按当前用户构建、目录0700和数据库0600 → 不要求系统locate组权限
索引构建成功 → 原子替换应用DB；失败/取消 → 保留旧DB并回传状态
根路径保存成功且实际变化 → 取消旧索引；保存失败或根路径未变化 → 保留在途索引
服务关闭 → 取消全部排队/在途索引 → 等待子进程结束后退出，最多等待2秒
应用DB存在 → locate -d；无应用DB → 尝试系统索引或有界回退
Linux、locate可用、索引可查询 → 参数数组启动进程 → NUL候选流
文件名关键词 → 转义glob元字符并加包含通配 → locate -b -i --字面模式 → 避免全库正则扫描
候选路径、根目录及符号链接映射 → 按完整相对路径段检查归属 → 实际文件检查
文件名、规范化关键词 → 大小写不敏感字面匹配 → 根筛选后应用数量上限
有效绝对文件路径、已匹配映射 → 保留网页前缀的库内路径 → 原提供器构造媒体项与播放URL
HTTP相对路径 → 路径段编码 → HTTP库原播放/代理流程
HTTP候选 → 有界HEAD校验 → 403/404剔除并保留可观测状态
命令缺失、索引失败、根不可读或索引无命中 → 有界并发目录遍历
预算耗尽 → 标记truncated；取消或超时 → 结束子进程并清理请求
HTTP无根目录回退 → 列表GET与候选HEAD共用取消信号 → 取消后不继续排队HEAD
目录映射发现 → 限目录数、条目数与发现时间 → 截断状态随查询回传
相同库、相同相对路径 → 去重；其他库同名文件 → 保留库归属
远端库搜索 → 已连接AASC节点业务命令 → 所属节点搜索并返回媒体项
界面切库、清除或新请求 → 旧搜索失效 → 不覆盖当前列表
搜索卡片 → 独立相对路径行及所在目录按钮 → 最小高度容纳路径与操作，不被封面比例裁掉
```

## 自测

```text
LLM控制专项 → 默认、权威同步、重连、保存失败、竞态、释放/恢复和其他设备路由
缺省LLM配置及首次页面 → 关闭；已有显式值与保存false → 按权威值生效
媒体搜索专项 → locate及遍历结果契约、目录边界、已删除项、中文及特殊符号
远端专项 → rootPath新增/编辑保存、所属节点搜索、结果URL保持归属
浏览器专项 → 库内搜索、清除、切库取消、根目录表单和LLM开关错误恢复
既有媒体库界面回归 → 普通库列表与夸克独立分享卡片分开验证 → 不再断言分享出现在普通库选择器
真实Linux索引、同一关键词 → 核对有效命中及耗时 → 不修改系统索引或用户媒体
系统索引排除/mnt、应用私有索引覆盖选定目录 → locate -d返回实际文件 → 反向路径与HTTP校验
符号链接目录、嵌套映射、重复别名与环 → 路径前缀正确、去重且有界退出
同一实际目录的不同HTTP别名 → 各自验证可访问性；仅按祖先实际路径断环，不因403别名跳过可访问别名
独立索引构建失败/取消 → 旧DB仍可查询 → 临时DB清理
服务重启、已有私有数据库 → 读取全部映射数据库mtime → 恢复ready及更新时间
网页自测 → 只读检查已同步LLM配置、根路径与模块资源 → 不切换开关、不建立索引
```

## Windows 本机开关
```text
supported = 非 Android 内嵌 且 arch 为 x64 且 platform 属于 [linux, win32]
网关启动时仅当 supported 且配置启用才允许创建本机执行器
快照 = 开关、平台支持状态、当前执行器状态、设备名、本地堆容量、后端、加载错误
执行器状态变化或控制端重连时推送快照；禁用后不展示旧设备
```

## 自动下载状态

```text
serverLlmConfig.snapshot → 开启时合并当前准备状态或本机执行器状态
进度变化 → 节流推送文件、字节、总量、尝试次数；重连下发最新快照
未启动网关 → Express 兜底处理器用第二参数 res 返回 503 LLM_SERVER_NOT_RUNNING
网关解析别名和映射 → 无定义返回 LLM_MODEL_UNKNOWN
已知但缺缓存 → 返回模型未下载、正在下载或下载失败
无可用路由且目标允许本机 → 返回当前准备或加载错误
```

## 本机推理内核选择、详细性能分析与一键性能测试（2027-01-02）

```text
持久化配置默认值（config-app-service）
  → llm.desktopGpuEnabled = false
  → llm.desktopGpuKernel = "auto"            // 允许 "auto" | "v2" | "v3"
  → llm.desktopGpuProfileEnabled = false     // 详细性能分析开关

createServerLlmConfig（server-llm-config.js）
  → snapshot(extra):
      → 输出 { type: "serverLlmConfig", supported, enabled, kernelPreference, profileEnabled,
               state, device, backend, localMemoryMiB, requestedKernel, kernel, fallbackReason,
               driverVersion, vulkanVersion, subgroupSize, memorySummary, modelLoadMs, allocatedDeviceMiB,
               filename, attempt, completedBytes, totalBytes, loadError, benchmark }
  → handle(data, ws):
      → getServerLlmConfig → 单发 snapshot()
      → setServerLlmConfig → 校验控制权限，校验 enabled(可选布尔)、kernelPreference/kernel(可选 auto|v2|v3)、profileEnabled(可选布尔)
          → 写入 config.set → 调用 changed({ enabled, kernelPreference, profileEnabled, reloadNeeded })
          → 全控制端广播权威 snapshot({ requestId })；失败单发当前权威值与 error
      → startServerLlmBenchmark / cancelServerLlmBenchmark → 委托 benchmarkController 处理，结果与进度通过 serverLlmBenchmarkStatus / snapshot 广播全控制端

server-app.js 内核/开关变更重载
  → changed({ enabled, kernelPreference, profileEnabled, reloadNeeded }):
      → desktopModel.setEnabled(enabled && desktopLlmSupported)
      → llmGatewayService.setLocalExecutorEnabled(enabled)
      → 若 enabled && reloadNeeded && desktopLlmExecutor 存在：
          → 调用 stopLocalExecutor()（递增 desktopLlmGeneration，断开并终止旧进程释放显存）
          → 若 llmGatewayService.localExecutorUsers > 0 && desktopModel 已准备：立即调用 startDesktopLlmExecutor() 单次重建

ServerLlmBenchmark（src/apps/server/modules/llm/server-llm-benchmark.js）
  → 状态机：idle | running | cancelling | completed | cancelled | failed（全局仅允许 1 个活跃测试）
  → 固定参数：固定中文 Prompt、固定 seed=20270102、固定采样参数（temperature=0.6, topK=20, topP=0.95, penalty=1.1, presence=1.0, frequency=0.15）、thinking=false、预热 16 tok、正式轮次 rounds=3、目标输出 [64, 128]
  → 执行流程：
      → 记录用户原有状态与执行器占用；暂停本机执行器避免双份显存冲突（测试独占单 worker 进程，测试期间不污染聊天历史/TTS/SubAI）
      → 逐个测试目标内核（compare 模式：['v2', 'v3']；单核模式：[kernel]）：
          → 启动独立 DesktopGpuClient(init: { configPath, kernel, profileEnabled: true })，记录模型加载耗时与设备/内核/回退信息
          → 预热 1 轮（不计入统计）
          → 分别对 targetTokens ∈ [64, 128] 执行 rounds 轮：
              → 检查 cancelled → 立即终止子进程并退出
              → 统计真实 promptTokens / completionTokens、prefillMs / prefillTps、decodeMs / decodeTps、ttftMs、avgTokenMs、gpuComputeMs、queueSubmitMs、fenceWaitMs、readbackMs、cpuSampleMs 及分模块耗时
          → 计算每项指标的均值与中位数，并保存输出文本哈希/前缀
      → 跨内核一致性校验：对比同轮次同 seed 下的输出前缀/字符重合度与核心内容正确性
      → 生成易复制纯文本报告（含硬件、驱动、Vulkan、显存、加载耗时、v2/v3 64 & 128 tok 均值/中位数、细分耗时、一致性结论）
      → finally：销毁测试 worker，恢复用户原有配置与本机执行器状态（若原先运行则按原配置重建）

ServerLlmSettings（server-llm-settings.js & upload.html）
  → 下拉框 serverLlmKernelSelect: auto / v2 / v3，变更即发送 setServerLlmConfig
  → 复选框 serverLlmProfileCheck: 详细性能分析开关，变更即发送 setServerLlmConfig
  → 运行状态区展示：GPU 型号、显存、Vulkan 后端、选择内核、实际加载内核、自动回退原因、Subgroup 与驱动版本
  → 按钮 serverLlmBenchRunBtn / serverLlmBenchCancelBtn / serverLlmBenchCopyBtn + 报告文本区 serverLlmBenchReport
  → 断线禁用输入并保留提示；重连由服务端快照自动恢复权威值与最近测试状态
```

## 本机推理内核回显（2027-01-02）

```text
DesktopGpuClient 收到 ready -> 读取 event.kernel，缺失则清空
DesktopLlmExecutor -> llm.status 包含 kernel，未就绪时清空
LlmRouter -> 仅保留就绪、已连接设备上报的有效字符串
serverLlmConfig.snapshot -> 仅就绪时携带 kernel，通过现有初始化、广播和重连下发
ServerLlmSettings.describe -> 已就绪时追加“内核 + 实际名称”或“内核未上报”
关闭或断线 -> 清空旧内核显示；不写配置，不修改自动选核及回退逻辑
```
