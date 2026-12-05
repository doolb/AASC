# 局域网 HTTP 管理

用户已确认先不使用 HTTPS，并允许局域网所有设备访问管理网页。当前监听由 `listen-address=0.0.0.0`、`port=38890` 指定，保留同端口本机访问；LAN 数据和管理操作仍要求令牌，真实同源回环延续免令牌规则。

HostConfig 新增 `allowLanHttp`，默认 false，不改变未配置部署的行为。明确开启后允许显式 RFC1918 IPv4 或新字段 `listen-address=0.0.0.0` 的 HTTP；新配置不直接接收 *、+、域名或公网 IP。旧 prefix 的限制及 HTTPS 兼容保留。全网卡模式内部使用 HTTP.sys 的 + 前缀，细节见 [地址端口拆分](listen-address.md)。配置只在启动时读取，不新增 HTTP 配置接口。

部署脚本增加监听地址及允许局域网 HTTP 参数，复用现有配置校验，备份 DLL/配置并保留令牌及其他插件。局域网模式自动创建针对目标 IP/端口的 Windows 入站规则（全网卡模式 LocalAddress=Any），RemoteAddress 为 LocalSubnet、所有网络配置文件生效。已有同名规则必须匹配，否则停止；失败仅撤销本次创建的规则并恢复旧文件。原 EXE 不修改。

验收覆盖配置边界、旧配置兼容、本机入口保留、Windows 实际启动与本地子网防火墙，以及从 192.168.1.39 直接访问页面/无令牌/错误令牌/正确令牌查询和浏览器登录刷新。局域网所有设备可建立连接，敏感操作继续认证；不增加 Linux 转发。

2026-11-26 已完成：构建和 74 项检查通过，原网页交互与 Windows Framework 实际插件域回归通过；实际 Windows 配置启用局域网 HTTP，两个入口均返回页面，防火墙实查为 TCP/38890、LocalAddress=192.168.1.101、RemoteAddress=LocalSubnet、Profile=Any。39 直接查询页面 200，无令牌及错误令牌 401，正确令牌查询 200；真实 Chromium 登录、运行状态、自动刷新和退出通过。模拟程序启动失败时恢复原文件并重新打开，重复部署保留配置与令牌通过。

Windows C 盘实测为零可用空间，曾导致 Framework 加载失败。仅清理本工程过期影子副本后仍不足，因此将本任务创建的原版 EXE 备份迁至 `D:\AASC-Tools\StreamerBackups\original-11b24b240a03420c814efef05b691f49\VirtualDesktop.Streamer.exe`，旧 C 盘备份文件路径保留符号链接。迁移前后 SHA-256 均为 `8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51`，当时释放约 25 MiB。备份目录其他文件和用户数据未修改。实际安装 EXE 保持原修改版哈希。

防火墙参数参考 [Microsoft New-NetFirewallRule](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule)。

## 192.168.1.61 运维 SSH（2026-12-01）

自研编码 API 选型建议（2026-12-01，未实施）：当前编码端为 Windows，抓屏使用 D3D11/DXGI，优先评估 DX12 Compute + HLSL；这是基于接入成本的建议，不代表实测性能或稳定性优于 Vulkan。可通过共享纹理和 fence 对接 D3D11/D3D12，但现有截图路径仍有 staging/CPU 回读，需要另行改造并验证纹理共享约束；必要时先 GPU 复制到可共享纹理。若编码端明确需要 Linux/Android，优先考虑 Vulkan Compute；Android 仅作为标准 H.264 接收端不要求编码端使用 Vulkan。算法与资源调度分离，HLSL 后续可经 DXC 编译为 SPIR-V，但绑定、布局和 wave/subgroup 行为仍需适配。当前只验证 D3D12 设备创建，尚未运行自研计算内核；下一步建议先验证颜色转换/整数变换与 CPU 参考结果，再实现标准 H.264 I 帧/CAVLC、P 帧和码率控制。参考 [Microsoft 共享资源与 fence](https://learn.microsoft.com/en-us/windows/win32/api/d3d12/nf-d3d12-id3d12device-createsharedhandle)、[Khronos HLSL 与 Vulkan](https://docs.vulkan.org/guide/latest/hlsl.html)。

D3D12/Vulkan 实测（2026-12-01）：使用临时原生查询程序和独立便携 FFmpeg，未替换 Streamer 文件、安装驱动或重启。环境仍为 Win10 build 19044 / AMD Custom GPU 0405 / 31.0.14033.2008。

| 路径 | 实测结果 |
| --- | --- |
| D3D12 Video Encode | 两个枚举出的 AMD 适配器条目均可创建普通 D3D12 设备；VideoDevice 与 VideoDevice3 均返回 `0x80004002`，VIDEO_ENCODE 队列创建返回 `0x80070057`。FFmpeg 显式 d3d12va 设备初始化也失败。当前 OS/驱动组合不可用，不据此断言芯片没有编码单元。 |
| Vulkan Video H.264 | GPU API 1.3.237 / AMD driverInfo 22.40.33.02；无 VK_KHR_video 编码扩展或视频队列。h264_vulkan 实测报缺少 `VK_KHR_video_encode_queue`，0 帧。 |
| Vulkan Compute FFv1 | 720p yuv420p / level 4 与 320×240 yuv444p / level 3 简化测试均在 shader module 创建时报 `VK_ERROR_INITIALIZATION_FAILED`；未生成有效帧。 |
| Vulkan Compute ProRes | 8.1 构建写出 30 帧 720p Proxy MOV，但解码报 slice 越界；master 写出 3 帧，但解码报 invalid plane data size / corrupt frame；均未通过有效码流验收。CPU ProRes 对照解码正常，旧版 Streamer 解码器也拒绝 Vulkan 输出。 |
| Vulkan 通用计算 | master 的 scale_vulkan 成功将 1280×720 缩放为 640×360，回读 3 帧并输出帧哈希，证明当前 compute shader 路径可运行。 |

FFmpeg 对照版本为 `n8.1.3-1018-g945159fc5b-20261130` 与 `N-129410-g7deb6639f9-20261130`，下载 ZIP 的 SHA-256 分别为 `dceb001e24fd17e66e2352ddc9c852a01fa3a9d4d339f9bedd64b929fa4714cf` / `52eff58cf9fb50d6eef11f2368fbbd31a479490405d39d271dfaddb63445b591`，均与发行资产摘要一致。本地诊断材料位于 `/tmp/aasc-gpu-probe-20261201/`，远端位于 MSYS2 同名临时目录。结论：现成视频编码路径未验证通过；通用 shader 可运行，自研编码仍需独立兼容性和正确性验证。微软编码能力查询文档标注最低 build 22000，当前 19044 不满足该基线；单纯升级系统也不保证驱动提供编码支持。

DX12 Compute Shader 编码可行性（2026-12-01，尚未实现）：用户提出用通用 GPU 计算替代 AMF。原生 D3D12/HLSL 可自行实现颜色转换、预测/运动搜索、变换量化、熵编码与码流封装，绕过 AMF 运行库及专用编码 API；仍依赖可工作的图形/计算驱动，并占用与游戏共享的 GPU 算力、带宽与功耗。该路线属于 GPU 计算编码，不会让 shader 直接调用 VCN。完整 H.264/HEVC 的依赖、码率控制、码流兼容和 GPU/CPU 同步需要独立验证，不能承诺比 CPU 编码快或达到固定帧率。若要求现有 H.264 客户端兼容，可评估简化 H.264（先 I 帧/CAVLC，再低延迟 P 帧）的原型；这是研究建议，非已批准实现。优先另行探测 D3D12 Video Encode / Media Foundation 硬件入口，AMF DLL 缺失不直接证明这些入口不可用；这些 API 仍要求 OS/驱动报告专用编码支持。参考 [Microsoft D3D12 Video Encoding](https://learn.microsoft.com/en-us/windows-hardware/drivers/display/video-encoding-d3d12)、[Khronos 计算着色器编解码实践](https://www.khronos.org/blog/video-encoding-and-decoding-with-vulkan-compute-shaders-in-ffmpeg)。后者是 Vulkan 的 FFv1/ProRes 等实现，不能当作已有 DX12 H.264 编码器。

社区候选检索（2026-12-01）：找到 [Ally2Deck-v3](https://github.com/steminvader/Ally2Deck-v3)，建议验证其明确指定的 ASUS ROG Xbox Ally `32.0.21025.27003`。已读取 README、BuildDriver.ps1 和 InstallDriver.ps1，补丁硬件 ID `PCI\VEN_1002&DEV_163F&SUBSYS_01231002&REV_AE` 与 61 一致；通过调整 INF/amdgcf.dat 并重新签名目录适配，保留 amdkmdag.sys 原文件。Windows 10/11 支持属于作者声明，尚未验证目标 Win10 build 19044。前代 [ally2deckV2](https://github.com/SuperSkypper/ally2deckV2) 作者报告 32.0.21025.27003 可在 OBS 硬件编码，而 32.0.21043.3002 不可，故不能随意使用新版替代。v3 安装会导入本地机器根/发布者证书、关闭 testsigning 并强制绑定驱动，需要重启；保留原内核签名不等于保证反作弊兼容。存在 [睡眠唤醒黑屏](https://github.com/steminvader/Ally2Deck-v3/issues/2)、[LCD 扬声器缺失报告](https://github.com/steminvader/Ally2Deck-v3/issues/4)（同帖也有音频正常反馈）。已定位 [ASUS 官方下载入口](https://rog.asus.com/gaming-handhelds/rog-ally/rog-xbox-ally-2025/helpdesk_download/)，尚未取得并校验该指定旧版安装包；当前只找到有作者实测依据的候选，未安装、未证实 61 编码成功。

官方驱动包核对（2026-12-01）：目标机主板与型号为 `Valve Jupiter`（LCD），BIOS `F7A0116`；当前 `oem6.inf` 的 DriverVer 为 `02/27/2023,31.0.14033.2008`，DriverStore 已存在 `amdenc64.dll`。Valve 页面 LCD 链接指向 `Aerith_Sephiroth_Windows_Driver_2309131113.zip`（713232954 字节）；通过 HTTP Range 读取 ZIP 尾部、完整中央目录（304 条目）及校验解压显示 INF，确认新版 `u0394729.inf` 为 `09/06/2023,31.0.21020.1014`，匹配目标 `PCI\VEN_1002&DEV_163F&REV_AE`。包内提供 amdenc 与 amf-pa-ml，但中央目录与显示 INF 均无 amfrt 运行库条目；不能将安装此官方包视为补齐 AMF 的方案。后续需验证适配此 APU 的 AMF 配套组件或其他驱动方案，当前没有已验证可用方案。仅下载诊断所需片段，未运行安装器、替换 DLL 或重启目标机。

AMF 补齐前提：Windows AMF 运行时由兼容的显卡驱动提供，现有 FFmpeg 已包含 AMF 编码入口，因此不需要先重新编译 FFmpeg。应先核对 Steam Deck LCD/OLED 型号及对应官方 APU 驱动包是否提供 AMF 和匹配组件，再决定修复或更换驱动；不能承诺仅复制 DLL 或重装 Valve 驱动即可成功。驱动安装后按实际输出帧验证 H.264/HEVC。参考 [AMD AMF API](https://github.com/GPUOpen-LibrariesAndSDKs/AMF/blob/master/amf/doc/AMF_API_Reference.md?plain=1)、[Valve Windows 驱动](https://help.steampowered.com/en/faqs/view/6121-ECCD-D643-BAA8)。本轮仅说明方案，未安装驱动。

AMF 只读诊断（2026-12-01）：SSH 主机为 SteamDeck / Windows 10 build 19044，物理显卡 `AMD Custom GPU 0405`，驱动 `31.0.14033.2008`，设备状态 OK。使用已安装的 `C:\Program Files\Virtual Desktop Streamer\ffmpeg.exe` 验证，虽然列出 `h264_amf`、`hevc_amf`、`av1_amf`，三个编码器均因 `DLL amfrt64.dll failed to open` 初始化失败、输出 0 帧。System32、SysWOW64、Streamer 目录及 DriverStore 检查未找到 AMF 运行库；当前部署不能使用 AMF，不能据此断言硬件本身不支持编码或支持 AV1。未安装驱动或修改远端配置。

按用户授权，使用已复制的 `D:\msys64` 安装 MSYS2 OpenSSH，与 101 保持服务方式一致。`msys2_sshd` 以 LocalSystem 自动启动，TCP 22 入站仅允许 LocalSubnet；登录账户为本机 `as`，密码按用户指定设置，不记录在仓库。禁用的 sshd 账户用于权限分离；复制来的主机密钥已替换为本机独立密钥。

已从 39 验证密码登录、MSYS2 根目录、Windows 命令、SFTP 上传读取删除和服务自动启动配置；未通过整机重启验证。安装临时插件已停用并删除；不重启 101，其原协议发现端口问题仍待处理。参考 [MSYS2 官方 SSHd 配置](https://www.msys2.org/wiki/Setting-up-SSHd/)。

## DX12 Compute 后续进展（2026-12-01）

后续进展：DX12 Compute 第一阶段已实现，61真实GPU的颜色转换/整数变换全部通过CPU逐项对照，见 [独立原型设计与性能记录](dx12-compute-encoder.md)。前文“未实施”指选型时状态；完整H.264编码器仍未实现。
