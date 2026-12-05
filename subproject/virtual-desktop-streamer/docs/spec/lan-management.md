# 局域网管理伪代码

```text
已有声明 = HostConfig.Validate / ManagementServer / 私有 host.json / Bearer 认证 / Windows 部署备份
新增定义 = allowLanHttp { 默认关闭 }、监听地址参数、LocalSubnet 防火墙规则、局域网实际浏览器测试
输入检查 = 管理启用 → 校验摘要 → 新地址/端口成对校验或读取旧 prefix；新字段允许 0.0.0.0，旧 URL 不接受通配
HTTP 校验 = 回环 IP 直接允许；其他地址必须 allowLanHttp 开启且为私有 IPv4 或新字段指定的 0.0.0.0
HTTPS 校验 = 保留显式主机规则；非 HTTP/HTTPS 拒绝
监听清单 = 全网卡使用 + 前缀；显式局域网 HTTP 另加入同端口 127.0.0.1；参见 listen-address 伪代码
部署预检 = 读取旧配置并保留令牌 → 应用显式参数 → 使用构建的 HostConfig 校验 → 显式地址时校验本机网卡拥有目标地址；全网卡时防火墙本地地址为 Any
共享目录兼容 = 读取构建 DLL 字节 → 内存加载校验程序集并创建指定类型 → 不更改系统远程程序集加载策略
规则预检 = 查找本工程按目标 IP/端口命名的规则 → 已有规则必须为相同 IP/端口、TCP、LocalSubnet、入站允许、全配置文件启用
部署操作 = 完整备份 → 停止目标进程 → 更新 DLL 与配置 → 缺少规则时只创建此目标的入站规则 → 启动验收页面和权威状态
部署异常 = 撤销本次新建规则 → 恢复原文件 → 打开原程序 → 报告不含令牌
实际跨机验收 = 39 直连 101 → 页面 200 → 无令牌/错误令牌 401 → 正确令牌查询 → 浏览器登录并确认运行状态和自动刷新
凭据处理 = 只为实际测试经已建立共享路径写入预先建立的 0600 临时文件 → 39 在内存使用 → finally 删除 → 不写日志和报告
自测 = 配置默认拒绝与显式开启、私网边界、公网/域名/通配拒绝、IPv6 回环兼容、监听清单和旧配置反序列化 + 原 HTTP/网页回归 + Windows 部署 + 39 实际浏览器
```

验收结果：74 项检查、原浏览器回归、Framework 实际域、Windows 配置预检/启动失败回滚/重复部署、39 实际 HTTP 与浏览器均通过。测试令牌只经预先建立的 0600 临时文件在内存使用，测试结束已删除。

## 61 的 MSYS2 SSH 运维流程

```text
AMF 只读诊断 = SSH 登录 → 查询 Win32_VideoController 名称、驱动版本、状态
工具 = 使用目标机 Virtual Desktop Streamer 自带 ffmpeg.exe
能力声明 = 查询 encoders 中 h264_amf / hevc_amf / av1_amf；列表不等于可用
实际验证 = lavfi 生成 1280×720 / 30fps 测试帧 → 分别启动 AMF 编码 → null 输出
运行库检查 = 查询 System32 / SysWOW64 / Streamer / DriverStore 中 AMF DLL
本次结果 = 三种 AMF 初始化均报告 amfrt64.dll 无法打开，输出 0 帧；常见目录未找到运行库
后续修复预检 = 确认 LCD/OLED 型号 → 核对适配 APU 驱动包及 AMF 配套组件 → 确认兼容性后安排安装与必要的重启
型号与当前驱动实查 = Win32_ComputerSystem / BaseBoard 得到 Valve Jupiter；oem6.inf 为 31.0.14033.2008，DriverStore 有 amdenc64.dll
官方包检查 = 从 Valve 页面提取 LCD ZIP 链接 → HEAD 获取大小 → Range 读取尾部 → 解析全部中央目录 → 解压并校验显示 INF → 检查设备 ID / DriverVer / AMF 文件声明
本次官方包结果 = 304 条目；31.0.21020.1014 匹配 DEV_163F / REV_AE；含 amdenc 与 amf-pa-ml，无 amfrt 条目
后续边界 = 官方更新包未提供缺失 AMF 运行库，不执行无依据安装；其他组件或驱动方案必须另行验证
社区候选 = Ally2Deck-v3 + ASUS 32.0.21025.27003；脚本硬件 ID 与 61 的 DEV_163F / REV_AE 匹配
证据分层 = 前代作者 OBS 成功报告 + v3 适配源码匹配 ≠ 目标 Win10 实测成功
版本约束 = 不使用作者报告 OBS 编码失败的 32.0.21043.3002 作为等价替代
后续准备 = 取得指定原始包 → 校验版本/签名/AMF 文件 → 准备驱动备份与回滚 → 安装前审查证书导入、驱动强制绑定及重启影响
验收补充 = AMF 有效输出 + 内屏/外屏 + 音频 + 睡眠唤醒；保留内核签名不能替代反作弊实测
无 AMF 方案评估（未实现） = 单独查询 D3D12 Video Encode / Media Foundation 硬件能力，不能从 AMF 缺失推断结果
Compute 编码原型（未实现） = 桌面 GPU 纹理 → 颜色转换 → 预测/残差 → 变换量化 → CAVLC 与码流组装 → 标准 H.264 客户端验证
原型范围建议 = 先 I 帧验证正确性 → 再 P 帧/参考帧/码率控制；熵编码可先 CPU 后 GPU，分别测量回读和同步成本
API 选型建议（未实施） = Windows 编码端 + 现有 D3D11/DXGI 抓屏 → 优先 DX12 Compute；编码端明确跨 Linux/Android → 优先 Vulkan Compute
选型边界 = 接收端使用 Android 不决定编码 API；D3D12 Video Encode 失败不等于 Compute 不可用；尚无自研 DX12 shader 正确性或性能实测
最小计算验证建议 = CPU 参考结果 → DX12 颜色转换/整数变换 → 回读逐项比较 → 验证 D3D11 共享纹理/fence 与必要 GPU 复制 → 再实现编码
可移植结构建议 = HLSL 算法与 API 资源调度分离 → DXIL 后端先验证 → 后续 SPIR-V 后端适配绑定/布局/subgroup → 各自正确性与性能验收
原型性能评估 = 固定画质与码率下比较 CPU 基线、GPU 编码耗时、端到端延迟、游戏帧率影响与功耗；不预设 720p/1080p 实时性能
本轮授权探测 = 临时目录生成 D3D12 能力查询工具 → 枚举真实 DXGI 适配器 → 创建设备 → 查询 VideoDevice3 与各 codec 支持 → 记录 HRESULT
Vulkan 实测 = 使用目标机 vulkaninfo 检查扩展与队列 → 独立便携 FFmpeg 检查 h264/hevc_vulkan 与 ffv1/prores_vulkan → 合成短片编码 → 有输出时解码校验
探测边界 = 不替换 Streamer 自带 FFmpeg、不安装显卡驱动、不重启；运行时/API 不支持与硬件不存在分别记录
本轮 D3D12 结果 = 普通设备成功；VideoDevice/VideoDevice3 E_NOINTERFACE；VIDEO_ENCODE queue E_INVALIDARG；FFmpeg 显式 d3d12va 初始化失败
本轮 Vulkan Video 结果 = API 1.3.237，只有图形/计算/传输队列；h264_vulkan 缺 VK_KHR_video_encode_queue
本轮 FFv1 Compute 结果 = 8.1/master 的 level4 测试均 shader module 初始化失败；8.1 简化 level3 亦失败
本轮 ProRes Compute 结果 = 8.1/master 可写出数据，但严格解码均失败；CPU 对照可解码，不能把进程退出 0 当作编码可用
本轮 Compute 控制测试 = scale_vulkan 1280×720→640×360 → 回读3帧 → framemd5 成功
结果归档 = /tmp/aasc-gpu-probe-20261201/reports 与 probe-reports.tar.gz；当前仅证明通用计算路径可运行，编码器/驱动兼容根因未定位
修复验收 = DLL 能加载 → AMF 编码器初始化 → H.264/HEVC 产生有效帧；任何一层失败均不宣称可用
结论边界 = 当前驱动环境 AMF 不可用；硬件编码上限未验证；不修改驱动或服务配置
```

```text
输入 = 用户授权的目标 61、D:/msys64、登录账户及凭据
预检 = 核实管理员身份、bash/sshd/cygrunsrv、现有服务与端口
准备 = 配置用户凭据；创建禁用的 sshd 账户与 var/empty
密钥 = 仅首次迁移时替换复制来的主机密钥；设置 SYSTEM 所有权与私钥权限
校验 = sshd -t 成功才继续
注册 = 写 LF 临时 shell 脚本；设置 /usr/bin PATH；cygrunsrv 注册 msys2_sshd
服务 = LocalSystem + Automatic + tcpip 依赖；启动 sshd -D -e
防火墙 = TCP22 / LocalSubnet / Any profile
验收 = 经认证管理通道取得公钥指纹，与扫描结果核对；严格主机校验后登录
实际测试 = 查询服务状态、根目录、Windows 主机名；SFTP 上传、读取、精确删除测试文件
清理 = 停用并删除本次临时任务 DLL/标记、凭据文件、报告监听
边界 = 不重启 101；不将 SSH 成功视为原协议视频验收通过
```

## DX12 Compute 后续进展（2026-12-01）

当前计算原型实现与验收见 [DX12 Compute伪代码](dx12-compute-encoder.md)；前文探测与选型流程保留当时结果。
