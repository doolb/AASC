# 插件宿主与补丁伪代码

## 用户自设令牌（2026-11-27，已实现并部署）

```text
已有声明 = HostConfig 统一 SHA-256 认证；admin-token.txt 本机主动查看；WS config.set/权威配置；回环免令牌策略
已移除限制 = 原文 32–256 字符 + Dashboard minlength/maxlength + 本机文件 256 字节门槛
新增定义 = HostAuthenticationSettings、可选 SDK 宿主配置代理、设置状态与修订号、管理页令牌输入和保存
设置流程 = 控制端输入用户值 → 现有已认证 WS 发送带 type=config.set 的宿主认证配置 → 宿主校验权限/字段 → 计算 UTF-8 SHA-256 → 保存令牌文件与宿主配置 → 统一认证快照生效 → 返回非明文权威状态
并发与失败 = 单一设置门串行 → 持久化失败恢复旧文件/配置 → 不发布半成功状态；不同客户端收到同一修订号，不广播令牌原文
长度规则 = 删除原文 min/max 和文件 256 字节专用判断 → 短值及超过旧上限值均能设置、认证、本机查看 → 保留摘要 64 位格式与通用消息容器检查
空值语义 = 待用户选择显式空字符串是否为有效 LAN 令牌；缺少 token 字段与显式空值分别处理，不能隐式放开 LAN
当前实施默认 = 保留已有 LAN 非空认证；先支持所有非空长短值；空值策略未另行确认前不改变 LAN 行为
HTTP 字符兼容 = 保留旧 Bearer 原文 → 新页面对 UTF-8 原文使用 AascToken Base64 编码请求头 → 宿主解码后统一摘要认证；WS 继续 JSON 原文
本机策略 = 原有真实回环资格继续免令牌 → 本机查看只返回实际配置值并禁缓存 → 远程读取仍拒绝
客户端 = 设置成功后更新本会话内认证资料 → 清空输入 → 后续新连接使用新值；地址可保存，令牌不进入普通持久化、URL 或日志
配置隔离 = 宿主认证配置更新不重置 autoSleep、媒体路径、端口或插件状态；不得另建重复 HTTP 保存/查询配置 API
验收 = 短值、超过 256 的值、错误值、缺字段与空值策略 → 管理 HTTP 与媒体 WS 同源认证 → 保存重启一致 → 失败保持旧值 → 本机查看/LAN 禁读及来源策略回归
Windows 回归 = 本机 WS 设置临时短值/长值/Unicode → 外部 Origin 强制管理认证 → 本机查看逐字相同 → 可选重启已校验路径的 Streamer 并验证同值 → finally 恢复原用户令牌；报告只写长度/修订号/结果
```

## Windows 初始化崩溃修复（2026-11-26，用户已确认）

```text
已验证事实 = 原版在 192.168.1.101 正常启动；旧插件副本在主入口初始化时异常退出；真实 Framework 插件域自测成功
差异审计 = 旧补丁移动 142843 个原方法 token → 现有入口 IL 校验不足以保证混淆程序可运行
补丁写出 = 使用保留元数据 RID 和字符串/签名堆偏移的写出模式 → 引导类型追加到模块末尾 → 不向原类型的方法区间插入新定义
写出验证 = 按原 token 逐项比较 TypeDef / FieldDef / MethodDef / Param / MemberRef / TypeRef / TypeSpec / MethodSpec 等表身份 → 发现原定义变化即拒绝输出
原方法保护 = 除 OnStartup 追加引导调用外，原方法 IL 操作数 token、用户字符串、分支及异常处理不变 → 嵌入资源摘要一致
Windows 验证 = 备份原文件并校验 → 先真实域自测 → 部署新副本 → 等待并验证窗口/进程及宿主初始化 → 失败保存诊断并恢复原版
Windows 进程内验证 = 临时用户数据目录 + 随机令牌摘要 + 随机回环端口 → 关闭目标旧实例 → 启动测试实例 → 认证上传示例 DLL → 启用/查询/停用并校验真实生命周期记录 → finally 关闭测试实例及监听、清除进程环境覆盖、禁用测试配置 → 正常打开已部署 EXE
调试工具 = 在 Windows 用户工具目录部署官方来源的便携调试器 → 通过已有 remote-gamepad 操作；调试文件、dump 和下载包不提交 Git
```

## 本轮实现约束（2026-11-26）

```text
已有声明 = 已检查的 EXE 哈希、App.OnStartup、.NET Framework 4.7.1
新增定义 = PluginContext、IStreamerPlugin、PluginManager、PluginDomain、ManagementServer、StreamerPatch
构建入口 = 子工程 package.json scripts → 编译 SDK、宿主、示例、补丁器及自测
补丁输入 = 原始 EXE + 本次编译的 SDK/宿主 → 新建输出目录
补丁检查 = SHA256 与程序集版本精确匹配 → 启动入口签名唯一 → 不存在宿主引导方法
补丁输入身份 = 只接受原有 8412fb16… 或官方 1.34.19.0 安装程序提取的 5add9376… 完整固定摘要 → 记录实际输入并在输出后复查，研究工具仍按原摘要限制
补丁操作 = 精确定位原启动入口内 StreamerManager 初始化调用 token 0x06000460 → 在成功返回后插入带异常捕获的反射引导 → 原有提前退出路径不启动插件 → 输出仍命名 VirtualDesktop.Streamer.exe
引导操作 = 从修改副本同目录加载宿主 → Start 异步初始化 → 缺失宿主或初始化失败不阻断旧启动路径
补丁完成 = 重新读取副本验证引导调用和原入口指令 → 复核原件哈希 → 记录输入输出与宿主哈希
管理默认 = 关闭监听；回环 HTTP 或显式 HTTPS；allowLanHttp 显式开启后允许私有 IPv4 的局域网 HTTP 并保留回环入口；拒绝通配绑定、公网明文 HTTP、空令牌哈希
认证 = 静态网页 GET 单独路由；真实回环资格可免令牌，其他数据与管理请求解码 Bearer/AascToken → SHA256 → 常量工作量比较配置摘要 → 失败返回 401
上传 = 认证 → 校验插件标识、Content-Length 和 SHA256 请求头 → 限制读入大小 → 验证托管 DLL 元数据 → 禁止覆盖运行中插件 → 同目录暂存和原子替换
插件存储 = 本机用户目录；插件 ID 只允许字母数字与短横线；拒绝符号链接或重解析点
插件启用 = 独立 AppDomain + 影子复制 → 按 SDK 接口查找唯一公开实现 → Start → 原子保存启用清单
插件启用异常 = 尝试 Stop 与卸载 → 不持久化启用；保存清单失败时回滚本次运行实例
插件停用 = 先原子保存移除后的清单 → Stop 与 AppDomain 卸载；即使 Stop 抛异常也执行卸载
卸载失败 = 保留运行实例引用和错误状态 → 拒绝重复启用或覆盖 → 允许再次停用重试
进程重启 = 从启用清单逐个恢复 → 单个失败记录错误并继续；默认不启动管理监听
所有状态修改 = 串行锁；管理请求逐个处理；关闭过程停止接收并释放插件域
自测 = .NET 10 测试认证/上传/持久化/故障回滚及版本受限补丁；生产 AppDomain 生命周期需 Windows 实测
无视频研究 = 使用原始导出类追踪 38810/38830/38840/38820 握手和媒体启动依赖 → 记录证据 → 未证明可兼容前不改协议
```

规范化全量导出已完成，但已有构建日志包含 1850 个错误；本轮不把该导出工程作为可用构建产物。插件补丁直接处理原始 IL，不依赖重编译厂商程序。

```text
输入 = 既有 Streamer EXE + 插件宿主 DLL + 明确的输出目录
原程序哈希 = SHA256(EXE)
若哈希与已检查版本不符 → 拒绝修改并提示版本不匹配
启动入口 = 精确定位 VirtualDesktop.Streamer.App.OnStartup
修改副本 = 在全新临时目录写出修改 EXE → 在入口插入异常保护的反射引导 → 保留原入口逻辑 → 验证后改名输出目录
校验 = 重新读取输出元数据 → 确认入口仅包含一次引导调用 → 原入口指令、分支目标及异常处理区间一致 → 验证输入文件哈希未改变
宿主启动 = 初始化插件目录与配置 → 注册进程退出清理 → 管理接口依配置启动
管理请求 = 验证回环资格或管理员令牌 → 校验插件名、体积和 SHA256 → 暂存并原子替换 DLL
启用 = 创建独立 AppDomain → 加载插件接口实现 → Start → 持久化启用状态
停用 = 原子保存禁用清单 → 调用 Stop → 无论 Stop 是否抛异常均尝试卸载 AppDomain → 卸载失败保留实例以便重试
异常 = 记录不含令牌的错误 → 返回失败 → 不影响 Streamer 启动
```

无视频模式：先确定服务端对视频通道和采集启动的依赖，明确能力协商、旧客户端回退、无视频流量及控制/音频行为；在验证状态机前不应用猜测性补丁。

```text
当前优先 = 校验输入 EXE 的哈希 → 在本地 artifacts 目录导出反编译工程 → 尝试编译
若编译失败 = 保留错误与阻塞原因 → 区分可修复的环境依赖和混淆造成的源码损坏
若混淆标识符包含控制字符或其他非法字符 = 生成单独的元数据规范化副本 → 在副本上重新导出 → 保留映射与原始哈希
名称规范化可能影响反射、序列化和虚方法绑定 → 编译成功也必须进行独立 Windows 行为验证
缺少框架引用生成的 ref 强制转换语法 = 仅在单独的诊断副本上作语法替换，继续探测后续错误；该替换不保证值类型引用语义，不能作为发布代码
诊断副本 = 将 ref 到 IntPtr 的非法写法替换为 Unsafe.AsPointer，空引用写法替换为 Unsafe.NullRef，并对无法还原的占位表达式使用诊断占位 → 重新编译以枚举下一层问题；不运行或发布该副本
验证 = 输入 EXE 哈希不变；不把导出文件、构建产物及厂商二进制提交到 Git
导出脚本 = 检查输入和工具路径 → 禁止覆盖已有输出目录 → 带 4.7.1 引用运行反编译器
构建脚本 = 指定导出工程 → 开启 Windows 目标并关闭重复的默认资源 → 执行普通 dotnet build
```

## 管理消息及自测

```text
GET /plugins = 认证 → 返回 type=plugin.list 及 id/installed/enabled/running/error 权威状态
PUT /plugins/{id} = 认证 → Content-Length / application/octet-stream / X-Content-SHA256 → 读取托管 DLL → 原子安装 → 返回 type=plugin.result
POST /plugins/{id}/enable = 认证 → 解析 type=plugin.enable → 启用 → 返回当前清单
POST /plugins/{id}/disable = 认证 → 解析 type=plugin.disable → 停用 → 返回当前清单
请求拒绝 = 401 未认证；400 格式或哈希错误；404 不存在；405 方法错误；409 状态冲突；411 缺少长度；413 体积无效；408 请求体读取超时；500 内部失败
Linux 自测 = 实际 HTTP 请求 + 测试生命周期替身 + 实际执行引导 IL 缺失宿主分支 + 真实 EXE 补丁、输入保护与重复输出哈希
Windows 自测 = 实际 Framework AppDomain + 实际示例插件 → Start / Stop / 重启恢复 / 停用替换
协议证据 = 输入精确哈希 → 从原始 IL 提取端口、方法 token 及相关调用 → JSON 输出；不修改媒体协议
```

协议状态机及媒体耦合的定位结论见 `docs/design/no-video-protocol.md`。Windows Streamer 启动、音视频、输入和旧客户端兼容仍需实机回归。

```text
媒体扩展 = PluginBootstrap 创建主域 HostMediaHub → PluginRuntime 为每插件传递可选 HostMedia 透明代理 → 插件停用前撤销全部所属会话 → 仍保持原生命周期 API v1；正式媒体流程见 remote-gamepad-plugin.md
可选媒体补丁 = patch-media 增加两个受版本限制挂钩并逐条审计原方法内容 → 输出 patchVersion 3、mediaHooks 和摘要 → 普通 patch 保留原仅启动引导行为
```

```text
用户指定令牌轮换验收 = 已认证 WS config.set → 等待 configured 与新 revision → 新令牌管理 HTTP 200 / 媒体 session.ready → 旧令牌管理 HTTP 401；不把凭据写入 Git
```

```text
新电脑插件排查 = 核对运行 EXE 摘要与 Host/SDK → 读取用户和机器插件目录变量 → 检查默认目录及全部祖先的重解析属性
联接路径修正 = 识别实际目录 → 用户 VD_PLUGIN_HOME 指向实际目录 → 重启宿主 → 重新测量管理和媒体端口
监听权限排查 = 读取 URL ACL → 当前用户临时建立目标 HttpListener → 成功则立即关闭 / 拒绝访问则要求管理员配置精确 URL 授权 → 再验证本机和局域网认证
```

```text
主目录解析 = 获取指定或默认根目录 → 向上寻找已存在目录并暂存缺失路径段 → 使用系统接口解析已存在目录的最终物理路径 → 拼回缺失段 → 检查物理路径不含重解析点 → 创建目录
Windows物理路径 = 打开目录句柄并跟随联接 → GetFinalPathNameByHandle → 规范化 DOS/UNC 前缀 → 释放句柄
Unix物理路径 = realpath 已存在目录 → 读取结果并释放系统缓冲区
宿主初始化 = 主目录解析结果作为配置、令牌、插件及数据的统一根目录；主目录以下的上传链接和包越界检查保持原规则
解析异常 = 保留原目录与文件 → 初始化报错；不回退到未经解析的路径
```

```text
发行验收 = 原 SDK 引用构建 net471 Host → 工作区与候选各 204 检查 → Windows 独立加载实际 DLL 验证联接 → 只替换 withplugin/Host DLL → 按实际 EXE 对应媒体补丁清单同步 host/sdk 摘要 → 保持配置及 EXE 原文件
```

```text
原厂发现不可用且插件正常 = 分别核验原厂 UDP 双栈端点和插件 HTTP 能力；插件成功不能证明原厂发现正常
诊断读取 = 主域账户 dwgx、发现套接字为空、旧 IPv6 端点所属不存在 PID → 保留证据，不更改插件认证配置
用户选择不重启 = 禁止执行整机重启，保留后续端点恢复及原协议复测任务
```

## 2026-12-02 61入站发现恢复（待确认）

其他设备连接61时，当前UDP38850未监听；原厂native借用日志存在pause-discovery，复查无四通道TCP连接，端口可正常双栈独占绑定。退出恢复待修复/验证，不改账号或防火墙，不重启设备。

```text
插件借用 → 记录发现暂停所有权
失败/取消/停止 → 归还本插件通道 → 等待原厂清理 → 恢复发现 → 验证38850与远端发现
外部会话活跃 → 不抢占；恢复失败 → 明确上报并保留诊断
```

```text
2026-12-02 用户授权服务重启验证：
  停止旧Streamer → 重启VirtualDesktop.Service.exe → 在as交互会话1启动Streamer
  验证新PID持有双栈UDP38850 → 验证插件运行与网页200
  npm test:discovery向61请求 → 原RSA/AES响应解密及Computer反序列化通过
  清理临时启动任务；EXE哈希不变；完整播放与生命周期代码修复仍待验收
```

## 2026-12-02 显示检查与桌面编码并发

```text
显示操作进入 → 短锁检查服务未关闭 → 活动显示操作计数加一 → 释放代理锁
执行显示后端枚举/500ms稳定性等待/模式修改 → 保留显示控制器自己的串行锁
显示操作成功或异常 → 短锁计数减一 → 唤醒停止等待者
桌面 ReadFrame → 既有桌面租约与编码器锁 → 不等待显示稳定性采样的代理锁
插件停用 → 标记已关闭以拒绝新调用 → 释放锁等待活动显示操作归零 → 关闭桌面与媒体租约
并发停用 → 等待首次停用完全完成 → 返回，不提前卸载插件域
```

```text
HostMediaHub.Touch → 同一 inputGate 先核对 owner → 仅本次触点新取得的占用可随手势结束归还
ReleaseInput / Revoke / Close → 取消当前触点并释放后端，普通键盘占用不因另一会话取消而释放
```

## 2026-12-28 重编译宿主元数据桥接（VendorMetadataResolver）

```text
函数 VendorMetadataResolver.TryCreate(vendorAssembly):
    校验 vendorAssembly 名称 == "VirtualDesktop.Streamer" 且版本 == 1.34.19.0
    分支 1（原版 IL 补丁 EXE）:
        若 vendorAssembly.ManifestModule.ModuleVersionId == 6dea84b4-ba87-49a9-9c29-1ffaa8932b17:
            返回直通解析器（沿用 module.ResolveType / ResolveField / ResolveMethod / assembly.GetType，100% 零回归）
    分支 2（重编译 C# 宿主 EXE）:
        若 vendorAssembly.GetType("Aasc.Streamer.RebuildMetadataV1") != null:
            绑定其静态查表委托：
                ResolveTypeByToken(int) -> Type
                ResolveFieldByToken(int) -> FieldInfo
                ResolveMethodByToken(int) -> MethodInfo
                ResolveTypeByOriginalName(string) -> Type
                ResolveMethodByOriginalName(Type, string) -> MethodInfo
            返回桥接解析器
    其余未知构建返回 null（拒绝绑定）

NativeMediaBackend / NativeEncoderBridge / NativeEncoderConfiguration:
    全部统一经 VendorMetadataResolver 获取宿主类型、字段、方法与原版混淆符号，移除裸 ModuleVersionId 写死判断
```
