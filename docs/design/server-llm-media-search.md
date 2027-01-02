# 服务端LLM开关与媒体库索引搜索

状态：2026-12-04已实现并部署到当前服务，专项、兼容回归及真实HTTPS/AASC验收通过；未构建APK或签名Offline发布包。

## 用户需求与范围

为服务器本机LLM增加运行时开关；优化媒体库搜索，在Linux利用locate索引；HTTP媒体库可配置根路径，参与命中文件到媒体URL的匹配。移动LLM保持既有CPU方式，设备级语音设置沿用现有实现。

用户进一步要求“llm默认关闭，你看下apache的目录”。已通过Apache配置和现有库配置确定本机HTTP根路径的实际含义：当前名为mnt的库URL为http://192.168.1.39，根路径应对应站点根/srv/http。该目录中的mnt符号链接指向/mnt；/mnt/aa/a.mp4应映射到该库内/mnt/aa/a.mp4，而不是/aa/a.mp4。根路径仍是可配置项，其他节点按各自部署填写。

## 现状证据

- config-app-service已声明llm.desktopGpuEnabled=true，server-app仅在startDesktopLlmExecutor启动时读取；没有对应控制端远端配置消息和即时启停流程。
- LlmGatewayService已有本机执行器使用计数、startLocalExecutor/stopLocalExecutor，llm-server任务负责公共网关生命周期，LlmRouter可选择其他就绪设备。
- voice-command-app-service.searchMediaFiles/searchInLibrary逐库逐目录递归list，HTTP列表还会补HEAD；MediaLibraryManager尚无共用search入口，HTTP库也没有本地根目录字段。
- 本机存在/usr/bin/locate，实际为plocate，支持NUL分隔和忽略大小写；不把本机安装情况当作所有Linux/Android节点的保证。
- 媒体库已有本机管理及AASC远端media.library.*流程，复用该流程保存新增字段，不另建重复配置接口。

## Apache及系统索引核查

- 运行中的/usr/bin/httpd使用/etc/httpd/conf/httpd.conf；httpd -t -D DUMP_RUN_CFG确认DocumentRoot=/srv/http。目录允许Indexes和FollowSymLinks，.htaccess未配置该媒体路径的Rewrite。
- /srv/http/mnt → /mnt；HTTP /mnt/aa/返回200。/srv/http/down → /home/as/Downloads，但HTTP /down/返回403，不能仅凭本地文件存在就宣称此映射可播放。
- /etc/updatedb.conf的PRUNEPATHS包含/mnt；当前/var/lib/plocate/plocate.db更新时间为2026-12-04 00:21 +0800。locate抽查^/mnt/无命中，^/srv/http/有目录项；系统索引不含该媒体树，并非缺少locate命令。
- config/config.json当前显式保存llm.desktopGpuEnabled=true；本轮只读检查，没有修改该用户配置。用户要求的默认关闭必须落实到缺省定义、启动回退和控制端初始状态，运行配置启停另走既有权威配置流程。

## 已实现行为

### 服务端LLM

控制端设置页增加“服务器本地LLM”开关，使用已有llm.desktopGpuEnabled，按用户要求缺省false；同步修改默认定义、服务端启动回退与控制端尚未收到权威值时的关闭状态。已有显式持久值不静默覆盖；本机需要关闭时通过同一权威配置消息保存false。消息包含type，服务端严格校验布尔值、config.set成功后广播权威值；控制端重连补发，失败恢复权威配置。

关闭立即撤销本机派单资格，清理本机在途/排队请求并返回明确取消或不可用错误，释放GPU进程，过期异步状态不能重新注册ready。网关和其他设备执行器保留各自生命周期。重新启用时仅在已有网关使用者需要本机执行器时启动，避免重复加载和无任务预热；已开始请求不自动重播。远端API profile不受本机模型开关影响。

### 媒体搜索

新增MediaLibraryManager共用搜索能力，供媒体库页面搜索及语音点播复用。Linux可读本地库、HTTP库配置的本地根目录优先通过locate查索引。HTTP根目录同时收集其目录符号链接对应的“网页相对路径→实际目录”映射，限制映射展开并排除环；候选必须落在根目录或这些映射实际目录内、实际存在且为文件，按文件名做大小写不敏感的字面匹配，再反向生成保留符号链接前缀的库内路径。相同前缀兄弟目录不属于映射。结果沿用现有mediaType、format、libraryId、path和URL约定；HTTP候选通过有界HEAD校验，403/404不作为可播放结果。

locate调用使用参数数组、NUL结果、超时与取消，不拼接shell；结果数量限制在根目录筛选之后执行，避免其他目录抢占限额。命令或索引不可用、根路径不可读时回退既有目录遍历，限制并发、扫描预算与结果数量；索引未命中时允许有界回退补查未收录文件。结果说明实际搜索方式以及是否受预算截断，保留索引更新滞后边界，不自动执行系统updatedb。

针对本机系统索引排除/mnt的事实，已增加应用独立媒体索引：按选定真实目录在应用缓存下保存数据库，由明确的“建立/刷新索引”操作调用updatedb的-U/-o/-l 0及应用专属裁剪配置；只索引所选媒体树，不修改/etc/updatedb.conf或系统数据库。缓存目录0700、数据库0600，普通用户可构建，不要求系统locate组权限。构建串行、有超时及取消，成功后原子替换，失败保留旧库；搜索用locate -d与转义后的字面glob查询，避免全库正则扫描。命令缺失或尚未建立时继续有界搜索并明确状态，不能把索引空结果伪报成已覆盖全部文件。

HTTP库添加/编辑表单增加可选rootPath，仅对应媒体库所属目标服务器的可访问文件系统；空值保持原有HTTP搜索。匹配成功后仍从HTTP库播放，中文、空格、#、?等文件名按路径段编码。所属节点上的查询复用AASC远端媒体库业务命令，主控不直接执行远端shell。

### 界面与配置

本地/HTTP等文件媒体库增加库内搜索与清除入口，展示相对目录，能够播放及回到所在目录；异步搜索切换库或取消后不覆盖新列表。根路径复用现有媒体库新增/更新持久化及权威结果同步，不新建HTTP配置读写接口；业务搜索查询允许使用对应查询入口。

## 验收与影响

验证LLM默认、开关持久化、多控制端同步、重连、非法值、保存失败、关闭竞态、反复启停、其他设备路由及真实GPU释放/恢复。验证locate成功/缺失/超时、根边界、已删除文件、中文特殊文件名、索引滞后、有界回退、HTTP相对路径/URL和远端所属节点执行，以及语音点播兼容和浏览器搜索交互。

实现涉及server-app、LLM网关及server-llm-config；MediaLibraryManager、media-library-index/search、语音点播、媒体查询路由及AASC远端命令；upload.html、websocket、server-llm-settings、media-library-search、根目录表单及卡片样式。文件与验证记录见对应task。

验收：开关专项6/6、搜索/浏览器/路由/实际私有updatedb专项12/12、兼容回归85/85、真实LLM服务5/5通过。当前本机开关已通过权威消息保存false，mnt库通过原配置CRUD保存rootPath=/srv/http，完整独立索引建成；重启仍可查询，WAV代理Range206及RIFF头正确。同一关键词三次完整HTTP查询约109/21/20ms，属于单样本观测，不代表所有查询的性能。

Apache和系统索引配置保持原样，用户媒体与模型未修改。Offline servicePackage/minApk/dependenciesPackage保持既有待出包true，其他状态保持false；未生成新的APK或签名发布包。

## Windows 桌面服务（2027-01-01）

本机开关支持非 Android 的 Windows x64 与 Linux x64。开关控制模型文件准备和网关按需加载。控制端从同一个 serverLlmConfig 快照展示本机实际设备、Vulkan 本地堆容量、后端、加载错误与释放后的待命状态。选卡和部署见 desktop-gpu-inference。

## 本机 LLM 下载反馈（2027-01-01）

控制端复用 serverLlmConfig 推送与初始化快照，区分检查、下载、重试、下载失败、等待网关、模型加载和显卡就绪。模型名称合法但缓存未就绪时给出可操作的提示，真实未知模型仍返回 400。已就绪的其他设备保持原路由优先级。
网关任务未运行时，兼容接口应返回 503 并提示启动 llm-server。

## 2027-01-02 服务器本地 LLM 内核选择、详细性能分析与一键性能测试

- **远端配置扩展（沿用 AASC WebSocket，不新增 HTTP 配置接口）**：
  - `config.set` 持久化新增 `llm.desktopGpuKernel`（`auto | v2 | v3`，默认 `auto`）与 `llm.desktopGpuProfileEnabled`（`boolean`，默认 `false`），与既有 `llm.desktopGpuEnabled` 共用 `getServerLlmConfig` / `setServerLlmConfig` / `serverLlmConfig` 协议。
  - 服务端严格校验 `kernel` 与 `profileEnabled`，持久化成功后向全部控制端广播权威快照（含 GPU 型号、显存容量、Vulkan 后端、用户选择内核、实际加载内核、自动回退原因、驱动/Vulkan 版本、Subgroup 大小与性能分析开关状态），重连自动补发。
  - 切换内核或性能分析开关时，若本机执行器已启动，服务端按代次撤销旧执行器、妥善取消在途请求并销毁旧进程释放显存，随后以新配置重建唯一执行器；加载失败时保留清晰错误，避免多实例泄漏。
- **一键性能测试与可复制纯文本报告**：
  - 控制端「设置 → 服务端 → 启用服务器本地LLM」区域新增：内核下拉框（自动 / `v2 Intel / 兼容内核` / `v3 NVIDIA 专用内核`）、详细性能分析开关、完整运行状态显示、“一键性能测试 / 中止测试”按钮、“复制测试报告”按钮及结果区。
  - 测试由服务端 `ServerLlmBenchmark` 串行管理（WebSocket 消息：`startServerLlmBenchmark` / `cancelServerLlmBenchmark` / `serverLlmBenchmarkStatus`），独立于聊天系统：**不写聊天历史、不触发 TTS、不注入 SubAI**。
  - 测试使用固定模型、固定 Prompt、固定随机种子与固定采样参数，先预热再分别测试 64 与 128 输出 Token；支持对比 `v2` 与 `v3`（不具备某内核支持时如实记录错误并继续其余项）；每种配置多轮运行并输出平均值与中位数，分离模型加载、Prefill、Decode、TTFT 与真实 Token 数速度，校验不同内核/轮次的输出一致性与正确性；支持随时中止，结束/中止/失败后强制恢复用户原有内核与配置，输出易于复制的纯文本报告。

## 2027-01-02 服务器本地 LLM 实际内核

「设置 → 服务端」在模型就绪后显示推理程序选中的内核原名，和显卡、设备本地内存、后端并列。Windows 与 Linux 共用只读状态。指定 v2 后仍可能回退 v3，不能从显卡或环境变量推断。内核名称来自本机执行器，不能据此判断其他设备处理的请求。
