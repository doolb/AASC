# DX12 Compute 原型伪代码

## NVENC兼容修复L4草案（待确认，尚未实现）

已有声明：decode.nals、decode.rbsp、decode.parse、decode.reference、GpuDecoder.run、GpuDecoder.read、现有CAVLC与NV12打包核。
新增定义：ParameterSets {SPS,PPS,编码尺寸,显示裁剪,采样格式,熵模式,量化,滤波}；AccessUnit {原始参数集,slices,帧标识}；SliceState {位边界,宏块范围,熵上下文,邻居状态,失败原因}；DecodeMetrics {完整耗时,输出位置,后端,正确性}。

```text
真实输入NAL → 校验起始码、RBSP与长度上界 → 解析并保存SPS/PPS语义
辅助NAL按已验证语法处理 → slice头关联参数集 → 构建实际访问单元和边界
保留原始参数集及码流；外部帧不再用自研Encoder头替换
按明确支持契约验证尺寸、裁剪、位深、采样、帧类型和可用语法
上传原始slice与参数 → 根据熵标记选择GPU CAVLC/CABAC状态机
按slice顺序解析宏块与残差并更新上下文；越界/非法符号标记失败
按空间依赖进行帧内预测、反量化、逆变换及重建
遵守滤波边界和相邻像素依赖执行去块 → 输出GPU NV12
检查GPU失败状态和完成fence；仅回读组取像素，驻留组校验在计时外取像素
对每帧与独立软件解码参考逐像素核对；失败不产生成功性能结果
先验收Baseline，再验收三段Main；全部当前NVENC输入及旧45组通过才完成修复
同码流分别测Compute/NVDEC，明确输出位置与计时边界，不隐藏CPU解析和GPU同步
更新源码依赖指纹及分发清单；不支持语法明确拒绝，不转用其他后端冒充Compute
```

当前仍为旧实现并拒绝四段NVENC输入；此草案只记录计划，代码变更等待项目要求的方案确认。

## NVENC输入兼容性自测伪代码（2026-12-02）

```text
取三段现有NVENC Main输出及对应软件解码I420参考
逐段调用现有Dx12DecodeProbe：记录输入SHA、参考SHA、进程退出码及错误
补充编码一段NVENC Baseline+CAVLC+g1/bf0的720p渐变6帧
要求编码退出0；独立软件严格解码退出0且I420字节数=1280*720*3/2*6
将补充码流及其参考交给Compute工具，记录实际结果，不重写或替换SPS/PPS
当前实现：读取输入 → parse比较固定SPS/PPS → 不匹配抛异常 → 返回失败
仅在parse及参考检查通过后创建GpuDecoder并运行GPU
本次四段均在SPS检查失败：成功解码帧数与GPU性能结果不可得，不报告耗时
```

此测试没有改变当前解码语法或放宽边界；NVENC兼容扩展仍未实现。

## 101对照执行约束与结果（2026-12-02）

```text
检查101可达性；不可达且用户要求WOL时：
  核实MAC=30:9C:23:6D:0D:BE → br0 UDP7/9广播及以太网魔术包 → 有限等待SSH
  只有SSH恢复且ARP匹配才确认恢复连接；发送成功不等于唤醒成功
读取实际CPU/GPU/驱动 → 上传现有工具到独立目录 → 比较传输包SHA-256
先探测硬件并结束探测进程，再串行运行正式性能测试
Compute编码：5帧预热+100正式帧；失败保留错误且不输出速度
  GPU封装共享纹理/普通buffer均DEVICE_HUNG → 记录待修复
  GPU计算+CPU封装模式 → 逐帧完整CPU编码对照 → 校验packet一致 → p50/p95
NVENC：相同图案预生成I420 → 内存stdin输入 → p1/ull/QP26/全I/无B/无lookahead
  6帧夹具验证；3轮新进程×600帧输出null → 中位批量吞吐，禁止标为单帧延迟
Compute解码：自研子集码流 → GPU驻留/像素回读各5预热100正式 → 独立参考像素验证
NVDEC先尝试同一码流：CUVID失败；原生H264+CUDA也失败 → 不提供同码流速度比
另列NVENC Main码流的NVDEC：显式CUVID+CUDA表面；回读组加入hwdownload
  每组6帧验证+3轮600帧；捕获stderr/进度/退出码/CPU与进程墙钟
  成功条件=退出码0且输出600帧且硬件输出证据成立，不允许软件回退冒充硬件
独立验证：三段NVENC码流各6帧 → NVDEC与软件解码I420大小和SHA完全一致
补跑45组Compute解码矩阵及截断拒绝 → 全部通过
保留失败报告；未测功耗，性能循环不写视频，不混合不同码流/输入转换/计时边界
```

结果：WOL成功，CPU/混合编码、NVENC及Compute/NVDEC各自受支持码流测试完成。纯GPU封装DEVICE_HUNG与自研码流NVDEC兼容仍待修复；详细性能和证据见对应design。

## 真实采集、原厂编码接入与子集解码（2026-12-02已实现，硬件对照待可用驱动）

```text
已有声明 = GPU编码内核、双共享fence、原厂共享D3D11桌面纹理、插件AppDomain生命周期
新增定义 = EncoderProvider { 能力、适配器、会话、输入所有权、输出包、时间戳、错误 }
新增定义 = DecodeCase { 码流、尺寸、格式子集、参考像素、后端、输出位置 }
输入来源 = 独立DXGI采集 或 原厂已经采集并缩放的纹理
有效桌面 = 新画面更新GPU缓存；超时复用缓存；首次无画面明确等待
鼠标事件 = 区分位置/形状和桌面有效性；无桌面更新不等于无可用画面
采集失效 = 拓扑/尺寸/方向/设备失效 → 废弃旧缓存及共享资源 → 重建 → 等待有效帧
共享交接 = 校验同一适配器LUID → GPU复制并发出生产fence → 编码等待 → 完成后发出消费fence
原厂接入 = 校验原始程序集指纹及IL契约 → 显式选用插件桌面H264提供者 → 保留原厂时间戳/元数据/发送链
编码输出 = 有界码流包及实际能力 → 原厂发送 → 对端解码 → 以实际插件帧计数与画面验收
卸载顺序 = 停止接收新输入 → 撤销注册 → 有界结束会话及GPU资源 → 插件Stop → AppDomain卸载
解码输入 = 相同内存码流 → 验证NAL/SPS/PPS/切片边界与支持子集 → 上传原始切片和索引
计算解码 = GPU CAVLC读取 → 反量化 → 逆变换 → 块内预测及重建 → GPU输出表面
硬件探测 = D3D12解码配置查询及实际创建；不可用时独立查询D3D11VA配置及实际创建
硬件证据 = 适配器/profile/硬件输出表面/实际后端；软件回退标记不可比较
正确性验收 = 独立标准解码像素与计算/硬件输出比较 → 覆盖QP/边界/静态/变化/截断输入
性能采样 = 预热 → 至少100帧 → 分别测GPU驻留完成和像素回读完成 → p50/p95/吞吐/CPU时间
计时边界 = 包含实际解析/上传/提交/等待；排除文件I/O、测试数据生成和结果比对
无可用硬件 = 如实输出不支持及原因，不推断哪个后端更快
结果约束 = 不将子集结果外推所有H264；功耗不可测时不宣称能效；异常GPU时间戳仅诊断
```

```text
SDK可选能力 = IPluginVideoEncoder → CreateEncoder(尺寸、LUID、QP) → Encode(共享句柄、时间戳、关键帧请求)
宿主注册 = 验证版本/H264 → 注册提供者 → 安装固定MVID的反射回调；失败撤销注册
打开会话 = 在注册锁内创建并登记；撤销 = 禁止新输入 → 等待现有同步编码 → 逐个关闭 → 即使某个失败仍关闭其余会话
原厂代理 = 主桌面factory返回值 → 复制基类字段到新增子类 → Initialize创建BGRA共享纹理/RTV/keyed mutex
提交 = Flush生产context → ReleaseSync(0) → 插件AcquireSync(0) → GPU复制和共享fence → GPU编码 → 只回读有效码流 → ReleaseSync(0)
发送 = 宿主AcquireSync(0) → 保留时间戳与原元数据 → 填码流长度/编码耗时 → 调用原厂发送；发送完成不等同对端收到
运行中失败 = 关闭插件会话 → 复制配置回原实例 → Initialize原编码器 → 下帧继续原路径
DXGI重建 = 清空GPU缓存/共享纹理/编码状态 → 重新枚举主显示器 → 新逻辑尺寸/旋转会话；超过3次失败终止
独立鼠标事件 = 记录事件；有缓存即复用；无桌面初始化元数据则继续有界等待；不合成光标
解码限制 = 严格匹配当前SPS/PPS → 连续宏块独立IDR slice → 每slice <=4096字节 → 不支持语法明确拒绝
GPU位读取 = 边界检查 → 读取与游标推进 → CAVLC查表/level/zeros/run → 逆量化/变换/预测；peek超界不改变失败状态
GPU输出 = I420重建中间buffer → GPU打包NV12 buffer → 仅回读错误状态；需要CPU像素时另行回读
GPU错误测试 = 合法索引配截断slice载荷 → GPU状态失败；不得以设备错误冒充语法拒绝
报告 = 所有像素及负例通过后一次性输出ok=true → p50/p95、平均进程CPU时间、适配器LUID
显式缓存 = --compile-shaders按源码/依赖/入口指纹写CSO；普通运行只读或内存编译，不自动写盘
硬件对照状态 = 61未提供标准H264配置 → 标不可比较；不启动软件后端冒充硬件成绩
```

状态：2026-12-01 第四阶段已实现内存编码、可选文件sink、CPU完整对照与分段计时；压缩数据布局沿用第三阶段。

```text
已有声明 = 61 普通 D3D12 设备探测成功、本地 MinGW、现有独立工具目录、SSH 测试通道
新增定义 = ProbeInput { 尺寸、图案、种子、迭代数、适配器标识 }
新增定义 = ColorContract { BT.709、limited-range、整数系数、舍入、裁剪、2×2采样 }
新增定义 = ProbeReport { 适配器、阶段、HRESULT、失配数、首个失配、耗时、样本数 }
输入检查 = 尺寸为正偶数、乘法与分配大小有界、测试次数有界；不满足时明确退出
参考输入 = 已知答案向量 + 黑白原色渐变棋盘 + 固定种子噪声
参考颜色 = 按 ColorContract 独立计算 YUV420 平面，与已知答案先行核验
参考变换 = 正负残差与极值 → 独立矩阵参考 → 有符号4×4整数系数
设备选择 = 枚举真实硬件适配器 → 记录LUID与驱动 → 创建设备与队列；禁止静默软件回退
初始化 = 编译着色器 → 根签名与计算管线 → 上传/默认/回读资源 → 描述符 → fence与事件
颜色执行 = 上传BGRA → 状态转换 → 计算Y与2×2色度 → 写入输出 → 同步及复制回读
变换执行 = 上传独立残差块 → 4×4整数变换 → 同步及复制回读
正确性 = 逐项比较CPU与GPU → 记录全部失配计数及首个坐标；任一失配则整体失败
性能 = 预热 → 至少100次采样 → 单独记录GPU时间与完整提交回读墙钟p50/p95
超时或设备丢失 = 记录阶段及原因 → 停止追加提交 → 安全释放资源 → 非零退出
完成 = 输出JSON与可选原始平面 → 明确标记仅计算验证、未生成H.264码流
实机执行 = 构建 → 上传61临时目录 → 核对哈希 → 运行测试 → 下载报告
后续门槛 = 计算验证通过 → 共享纹理验证 → 预测量化/CAVLC/NAL → 严格解码 → 串流集成
```

## 第一阶段数值与运行契约

```text
图像布局 = 输入每像素一个32位BGRA字，alpha不参与计算；Y/U/V输出为独立连续平面，每样本32位整数以便校验
颜色系数 = Y:(11966,40254,4064), U:(-6596,-22189,28785), V:(28785,-26145,-2640)，分母65536
亮度 = floor((11966R+40254G+4064B+32768)/65536)+16 → 裁剪16..235
色度 = 2×2内R/G/B分别求和 → 系数加权 → floor((加权和+131072)/262144)+128 → 裁剪16..240
采样位置 = 每个不重叠2×2方块居中box平均；负数按向下取整，CPU显式实现以消除语言差异
变换矩阵 = 行依次[1,1,1,1]、[2,1,-1,-2]、[1,-1,-1,1]、[1,-2,2,-1]
参考系数 = 矩阵 × 4×4残差 × 矩阵转置；GPU用行列蝶形；无量化/缩放/预测，不能直接当作H.264码流
残差布局 = 各块连续16个有符号整数；覆盖ceil(width/4)×ceil(height/4)个独立块，取值-255..255
输入边界 = 宽高2..4096且偶数，总像素不超过4194304；迭代100..1000；预热5次；fence超时5000ms
设备选择 = 默认首个可用真实硬件，允许显式DXGI索引；记录名称/vendor/device/LUID/驱动版本，无WARP回退
执行队列 = COMPUTE；SM5.0 HLSL经系统D3DCompile编译；描述符表含一个SRV及一个UAV，双管线独立资源
GPU计时 = 颜色与变换dispatch分别用timestamp包围，不含上传回读；不可用时明确null和原因
墙钟计时 = CPU上传内存复制、命令录制、提交、fence等待、回读内存复制；不包含输入生成/CPU参考/比较/JSON写入
结果检查 = 每次预热及正式迭代都与CPU参考比较；同时计算输出摘要；任何失配均退出非零
计时向量 = 逐个正式样本输出，p50/p95按最近秩统计；结果明确未产生视频码流
异常出口 = stdout输出JSON失败对象，stderr只做进度；资源RAII释放；不修改系统/驱动/Streamer
本地自测 = 独立CPU参考测试覆盖已知颜色、混合2×2色度、矩阵DC/脉冲/负残差、尺寸/参数边界
Windows脚本 = 执行小尺寸图案组和两种全尺寸性能组 → 校验退出码/JSON/硬件标记/样本数/失配数 → 记录操作系统/显卡与文件哈希
```

## 实际验收记录

```text
构建入口 = npm run build:dx12-compute → 本机CPU检查 → 静态链接Windows工具 → 复制shader/Windows脚本 → 写SHA-256 manifest
CPU自测入口 = npm run test:dx12-compute → 4211项已知答案/独立BT.709浮点容差/矩阵/输入边界检查通过
Windows入口 = npm run test:dx12-compute:windows → 校验manifest → 13组GPU用例每组105轮 → 5组失败用例
Windows结果 = 1365轮逐项一致 → 最小I420字节为63,173,32,235,128,128 → 最小残差块导出64个零字节
环境 = Win10 19044 / AMD Custom GPU 0405 / 31.0.14033.2008 / DXGI索引0 / COMPUTE / cs_5_0
720p耗时毫秒 = 颜色p50 0.20068、p95 0.45968；变换p50 0.45828、p95 0.48268；完整上传提交回读p50 6.4015、p95 7.6673
800p耗时毫秒 = 颜色p50 0.18632、p95 0.50960；变换p50 0.50916、p95 0.53544；完整上传提交回读p50 6.4124、p95 8.1340
脚本异常策略 = 开始写success=false → 全部通过才写success=true → catch记录失败原因并退出1
未覆盖实机异常 = GPU挂起/设备移除；保留5秒等待与HRESULT报告，不把检查代码当作实测通过
结论 = DX12计算基础可运行且本组正确性通过；共享纹理、预测量化、CAVLC/NAL、解码及串流仍待实施
```

## 第二阶段：共享纹理与H.264无压缩码流基线（已实现）

```text
输入模式 = buffer（保留原行为）或shared-texture；新增sequence=static|alternating，默认static
共享资源 = D3D12创建BGRA8 DEFAULT共享纹理与两个SHARED fence → NT句柄 → 同LUID的D3D11设备打开 → 关闭临时句柄
纹理flags = ALLOW_RENDER_TARGET | ALLOW_SIMULTANEOUS_ACCESS；初始与交接状态COMMON
设备约束 = 实际D3D11 adapter LUID必须等于D3D12；需要Device5/Context4，不支持则明确失败
生产步骤 = D3D11 Wait(consumed,上一序号) → 合成BGRA上传普通D3D11纹理 → GPU CopyResource到共享纹理 → Signal(ready,本序号) → Flush
消费步骤 = D3D12 queue Wait(ready,本序号) → 共享纹理COMMON→NON_PIXEL_SHADER_RESOURCE → Texture2D.Load取RGBA、四舍五入恢复字节 → 颜色转换 → 恢复COMMON → Signal(consumed,本序号)
复用验收 = static保持画面；alternating交替原RGB/反色及原残差/相反数 → 每轮与对应CPU参考比较，捕获旧帧与读写重叠
测试边界 = 合成输入仍有CPU→D3D11上传；D3D11→D3D12交接无CPU像素回读；尚未连接真实DXGI采集
码流基线 = CPU自写H.264 Baseline Annex B：SPS/PPS + 全IDR I-slice + I_PCM宏块，GPU负责共享纹理颜色转换
码流参数 = 8位4:2:0、逐行、无B帧、无重排序、30fps、BT.709 limited-range；编码尺寸补齐16、SPS裁剪恢复原偶数尺寸
封装步骤 = Exp-Golomb与位写入 → 宏块I_PCM对齐 → 按Y16×16/U8×8/V8×8写样本 → rbsp尾位 → NAL防竞争字节 → Annex B起始码
基线约束 = I_PCM不做预测/量化/CAVLC，不计压缩收益；原独立变换内核不谎称参与该码流
输出开关 = --h264-output FILE，默认不输出；帧数固定前6个正式采样帧，额外CPU参考I420文件用于独立解码比较
输出标识 = videoMode=h264-ipcm-baseline或none，videoFrames与videoBytes；单独记录CPU组码流耗时，不混入内核计时
码流验收 = 本地和61使用FFmpeg严格解码6帧 → frame数/尺寸/color元信息检查 → 与CPU参考I420逐字节比较
错误边界 = 尺寸/模式/序列非法、输出路径不可写、共享API失败，均非零退出；不回退CPU冒充共享GPU成功
后续 = 真实DXGI纹理接入与缓存重建；GPU预测/量化及CPU CAVLC替换I_PCM；再测压缩率/画质/延迟
```

## 第二阶段实际验收

```text
CPU检查 = 4225项参考/输入/Exp-Golomb/NAL防竞争/PCM边界检查通过
共享验证 = 13组buffer静态 + 13组shared-texture交替 → 2730轮颜色/变换逐项一致；共享计数均105
错误用例 = 原5组 + 非法输入模式/序列/视频输出路径 → 共8组均非零退出
视频输出 = 5种尺寸各6个全IDR I_PCM帧 → 61 FFmpeg master严格解码 → 哈希与CPU I420一致
跨机复核 = 下载相同61码流 → 本机FFmpeg 9.0.1严格解码 → 每字节一致、尺寸/颜色/时长正确
码流异常验证 = 本机截断PCM载荷 → 解码失败；全0/全255 PCM测试防竞争字节插入及恢复
计时边界 = GPU timestamp与提交回读各100样本；CPU码流+参考文件写入仅6样本，分开报告
720p共享结果毫秒 = 颜色p50 0.14916 / p95 0.43696；变换p50 0.46816 / p95 0.48572；提交回读p50 6.2899 / p95 8.1891
800p共享结果毫秒 = 颜色p50 0.16284 / p95 0.48856；变换p50 0.51904 / p95 0.54360；提交回读p50 6.4871 / p95 8.5859
输出边界 = 六帧720p为8337686字节、800p为9264086字节；GPU变换系数未接入PCM，不能宣称压缩编码完成
下一阶段 = 真实DXGI纹理/模式变化接入；预测/量化/重建闭环/CAVLC压缩；硬件解码客户端与串流验收
```

## 第三阶段：DX12 帧内压缩（2026-12-01，已完成验证）

需求：把共享纹理得到的 YUV 直接送入 GPU 预测、整数变换、量化、反量化和重建；CPU 只对回读的量化系数执行 CAVLC 和 NAL 封装。保留 I_PCM 对照模式。

采用每宏块一个独立 IDR slice、I4×4 DC 预测、4:2:0 色度 DC 预测、色度 DC Hadamard、固定 QP（0..51），关闭去块。宏块间独立，宏块内部按标准块序依赖已重建像素。当前不包含 P 帧、码率控制、真实 DXGI 输入或生产串流接入。独立切片有额外码率开销。

验收：标准 FFmpeg 解码与编码器重建逐字节一致；覆盖不同 QP、奇数宏块边界、噪声/渐变/纯色、交替输入；61 实机核对系数和重建以及 GPU 时间。记录实际压缩比、PSNR，不能以 I_PCM 解码成功替代压缩验收。CAVLC 码表使用 minih264 的 CC0 数据并记录来源。

```text
encode_intra(yuv, qp):
  GPU 每线程处理一个宏块，边界像素复制填充
  按 H264 4x4 块扫描顺序:
    由本宏块已重建的上/左边缘求 DC 预测，边界默认 128
    残差 -> 二维整数变换 -> QP 量化 -> 输出量化系数
    反量化 -> 逆整数变换 -> 加预测并裁剪 -> 保存重建
  色度每平面做四个 4x4 变换，提取 DC 做 2x2 Hadamard
  分别量化 DC/AC；反量化/逆 Hadamard 后恢复 DC，逆变换得到重建
  CPU 对 GPU 输出按块扫描；推导同 slice 的 nC，编码 coeff_token、level、total_zeros、run_before
  每宏块封装单独 slice（帧内 DC、固定 QP、去块关闭），每帧共用 idr_pic_id
  标准解码后对照 CPU 重建，另记录相对原始图像的 PSNR 和文件大小
```

第三阶段性能修正（实现前补充）：61 首测 CPU 封装含文件写入 720p 渐变约94ms、噪声约245ms。减少无必要的堆分配并按字节填充位流，维持完全相同的码流字节。

```text
CAVLC(block):
  用最多16项的栈数组收集非零位置和level；用实际非零数作为长度
  扫描输入使用固定数组与显式长度，不为每块构造vector
Bits.put(value, count):
  循环到count为0：按当前输出字节剩余空位取最多8位，批量填充
  只有开始新字节时扩展输出数组；保持MSB-first及原来的溢出检查
验收：新旧同输入码流 SHA-256相同；重新严格解码；分别记录CPU/GPU耗时
```

数据布局与同步：

```text
Options.videoMode = ipcm | intra（默认ipcm）；Options.qp = 0..51（默认26）
每宏块输出776个int32:
  [0,256) = 16个亮度块，每块16个行序系数，块序采用8×8组内扫描
  [256,384) = U/V各4个块，块内DC占位为0，AC位于1..15
  [384,392) = U/V各4个Hadamard量化DC
  [392,776) = 行序Y16×16/U8×8/V8×8重建像素
D3D12:
  颜色UAV -> NON_PIXEL_SHADER_RESOURCE，绑定到intra的t0
  根常量第四项设为QP；每32线程一组，宏块数向上取整
  intra前后写timestamp；结果UAV转COPY_SOURCE回读后恢复
  不在颜色转换与intra之间回读像素；CPU只在提交结束后取验证数据和系数
验证:
  标量C++与HLSL共用intra-core.h算术源，用于验证GPU执行一致性
  FFmpeg独立解码器是规范语法与重建的独立判据，不能把共用算术源称为独立算法参考
  原始I420与重建I420分开保存；PSNR使用全部YUV样本均方误差，完全相同时PSNR为null且lossless=true
  I_PCM大小基线在正式计时前计算；cpuBitstreamAndFileWriteMs含CAVLC/NAL与三文件写入
```

验收已完成：4,337项CPU检查，61的45组GPU（4,725轮）/10组错误用例，24段Windows/Linux严格解码与重建一致，45组CPU压缩夹具通过；24段码流在封装优化前后SHA-256不变。详见design的第三阶段验收结果。

## 第四阶段：内存编码及CPU对照（2026-12-01）

用户确认取消基准测试中的必需写盘，并要求测CPU编码耗时。需求分析沿用 analyze-requirement-level 的 enterprise 模式：主L6（输入/输出与指标契约），次L4（测量边界），范围明确，可开发；必须落实到下列伪代码。两项强证据是“关闭文件输出分别测耗时”和“看看CPU编码需要耗时多少”。风险为把等待当回读、把计时混入校验、把不存在的网络队列记为零。

设计：编码器返回内存packet；输出sink为none/memory/file，保留原 --h264-output 兼容。intra无输出路径默认memory，每轮实际运行CAVLC；文件输出仍只保存6帧以便严格解码。内存模式不打开或创建媒体/参考文件。独立工具尚无网络发送队列（现有WebSocket发送在生产插件中），networkQueueMs=null且networkStatus=not-connected；本阶段不虚构队列，也不扩展生产协议。

CPU对照使用相同的C++标量算法，单线程，不等同于x264/x265：每轮从同一BGRA执行颜色转换、预测/变换/量化/重建及CAVLC，不复用预计算结果；分别记录和测量总耗时，码流与GPU路径逐字节比较。CPU校验与文件IO均在编码计时外。

```text
已有声明 = GPU共享纹理与压缩核、标量参考、CAVLC、VideoOutput文件写入
新增定义 = sink {none,memory,file}, cpuBenchmark {on,off}, stageMetrics, packetDigest
操作流程:
  解析sink；无显式sink时有h264-output为file，无路径intra为memory，其余none
  file必须指定输出；memory/none拒绝h264-output；memory另拒绝dump-prefix，none保留旧核dump行为；CPU对照仅支持intra编码
  预生成校验参考（计时外）；只有file模式预生成原始/重建字节与I_PCM大小对照
  每轮GPU执行：记录上传/命令录制，提交至fence完成，Map及内存复制
  GPU timestamp分别覆盖颜色/独立变换/帧内压缩/所有回读复制
  每轮memory运行CAVLC，预热5轮后记录100轮；file保留6帧输出
  编码完成后单独写packet/参考文件并flush，记录write+flush时间（不宣称物理介质持久化）
  首6帧packets含headers计算内存SHA-256，与文件SHA-256比较；累计正式编码帧数/字节数
  CPU对照开启：每轮从BGRA重新转换、计算、封装并独立计时；计时外对比GPU packet
  readbackCopyMs仅Map/memcpy，gpuReadbackMs仅GPU复制，submitFenceWaitMs含GPU执行与同步，不相加重复计时
  gpuPathToPacketMs按每轮wall+同轮CPU封装求和后统计，排除逐项校验；不是端到端串流时延
  networkQueueMs=null；无队列时不能报告0或假装测量网络发送
```

第四阶段验收通过：4,347项CPU检查；61的45组原有GPU+4组内存/CPU（共5,145轮）、15组负例、24段严格解码；400个正式CPU对照帧与GPU packet一致，内存模式未创建媒体文件。schema 4将CPU封装与文件IO分离，各计时定义见usage。性能详见design第四阶段。

## 第五阶段伪代码：GPU码流封装

已有声明：GpuProbe.run、intraFrame、PacketOutput、宏块系数缓冲。
新增定义：GpuPacket {scratch, lengths, offsets, status, compact, readback}；entropy；verification。

```text
解析并校验entropy和verification；packet要求GPU帧内编码且禁止旧dump
预先生成两种图像相位与两种帧编号的CPU参考码流，排除校验计算计时
GPU预测变换输出 -> GPU熵编码读取各宏块392个系数
各宏块：写AnnexB及NAL头；按CPU语法写切片头、CAVLC和尾位
每完成RBSP字节插入必要防竞争字节；按4字节聚合写专属scratch；超容量或非法level标记失败
UAV屏障 -> 每256个宏块在组共享内存并行前缀扫描，写局部偏移/组总长/组错误
UAV屏障 -> 单线程扫描至多约65个组，写组基址、总长和失败状态
UAV屏障 -> 各宏块负责起始偏移向上对齐至下一宏块起始偏移向上对齐前的32位字
字节越过本切片时从下一切片scratch读取，尾字清零填充；无重叠写入
复制总长与状态到小readback，等待fence；错误立即失败
依据总长复制compact的有效字节到readback，等待fence并Map到packet
full模式额外执行并回读原验证缓冲；packet模式跳过独立变换和所有系数/像素回读
计时停止后packet与预计算CPU码流逐字节比较；可选重新运行完整CPU路径并计时
file模式才写6帧验证文件；memory模式100帧计时无媒体文件
报告GPU熵编码、扫描合并、复制、两次提交等待、完整路径耗时；未执行CPU封装字段为null
```

构建缓存伪代码：显式compile-shaders读取所有着色器和依赖源，结合入口/宏/编译选项生成内容指纹；编译8个入口并写带指纹的CSO。正常编码只读匹配指纹的CSO，缺失则内存编译，不创建缓存。指纹仅防旧源码缓存误用，分发完整性由SHA-256清单负责。

时间戳诊断伪代码：GPU query按命令执行顺序编号、同一命令列表解析；保留全部未过滤原始样本并报告gpuTimestampStatus=raw-diagnostic；61细分计时存在异常低值，性能结论以包括两次fence等待的CPU墙钟完整路径为准，不对异常原因作未经验证的归因。

第五阶段GPU路径验收通过：4,354项CPU检查；52组文件+9组内存+1组像素上限边界，共6,510轮GPU执行；其中59组GPU熵编码共6,195轮packet逐字节比较，9组完整CPU对照共900正式帧；52段312帧独立严格解码；动态容量注入明确失败。正常packet路径仅回读压缩字节和诊断数据，不回读系数/像素，不写媒体文件。完整性能及测量边界见design第五阶段。

最终回归：旧45组GPU+4组内存、15组负例及24段独立解码通过；本机FFmpeg 9.0.1另行复核GPU生成的52段码流，全部重建像素一致，截断负例拒绝。分发18项清单资源SHA-256及大小一致。

## 2026-12-02 编解码联合修复（已确认并完成互通修复）

用户确认“编码解码一起修复”。编码端保持压缩 I4x4/CAVLC，增加少量多宏块切片及跨宏块预测/非零系数上下文；排查 NVIDIA GPU 封装挂起。解码端继续实现真实 NVENC 全 I 的 Baseline/CAVLC 和 Main/CABAC，不使用硬件或软件解码结果冒充 Compute。两条链路分别通过独立软件解码逐像素核验后才完成，I_PCM 单切片仅作诊断对照。

```text
GPU封装边界修复:
  每个内存读取先构造合法地址，再选择读取结果；不能依赖 HLSL 条件表达式跳过越界读取
  前缀和的 lane-step 使用饱和减法；无效 lane 读取合法元数据再置零
  合并跨切片字节先选择合法切片/偏移，仅执行一次 scratch 读取
  保留每阶段 UAV 屏障、容量错误状态和设备移除错误
多宏块切片:
  根据宏块行建立少量连续条带 SlicePlan；切片内部按依赖顺序预测和重建
  同 slice 的左/上宏块参与 DC 预测及 CAVLC nC，边界明确不可用
  每 slice 只有一个 slice_header 和 rbsp_trailing_bits；宏块位流不对齐、不插入终止位
  CPU 与 GPU 使用相同 SlicePlan；GPU 熵编码/防竞争字节/封装保持在 GPU
  原生会话采用相同编码核；C ABI 与压缩包回读契约不变
联合验收:
  自研压缩编码 -> FFmpeg 软件解码 与显式 NVDEC 回读逐像素相同
  原始 NVENC Main/Baseline -> Compute 与软件参考逐像素相同
  保留旧45组、截断与边界用例；通过后同步分发 changlog.txt
```

### 联合修复实际数据流（2026-12-02，已通过限定范围回归）

```text
CPU入口:
  按字段解析Baseline/Main SPS、PPS、VUI/HRD与IDR I切片；保留原始参数集
  每slice上传16个uint: RBSP范围、首/尾宏块、位游标、QP、CABAC、去块参数、画面标识
  校验渐进8位420、裁剪与容量；拒绝P/B、交错、高位深、slice groups和不支持的扩展
GPU入口:
  按slice启动一个线程；每次最多8宏块，CABAC上下文使用每组460项共享数组
  CAVLC/CABAC解码模式与残差；维护同slice相邻非零计数及预测模式
  I4x4九模式/I16x16四模式/色度四模式 -> 反量化/逆变换 -> 带边缘填充的I420像素
  切片状态保存于GPU States；宏块模式/计数在Work，下一次调度继续读取
  每8次调度提交并等待fence，无中间像素或熵状态回读；UAV屏障连接调度
  全I去块按宏块光栅、垂直边再水平边处理；依据slice去块规则控制跨slice边缘
  pack核裁剪并输出NV12；驻留模式仅在计时结束后另行回读核验
  截断输入必须在GPU报错；CAVLC I_PCM支持，CABAC I_PCM当前明确拒绝
编译:
  DXC v1.9.2609 + cs_6_0/HLSL2018/O3；DXC ZIP固定SHA256并只提取白名单文件
  DxcCreateInstance在内存编译；正常使用匹配源码指纹缓存或内存编译，不写盘
  显式compile-shaders才生成CSO；指纹包括所有新增依赖和编译器版本
  SDK接口在全局命名空间声明，避免MinGW把匿名命名空间COM类型错误去虚拟化
验收:
  CPU旧45组、条带45组及四段NVENC逐像素通过；GPU四段正式6样本/截断检查通过
  128宏块长提交曾在800p/噪声触发TDR；改为8宏块与分批提交后通过
  编解码扩大回归及分发完成；101原生DXGI首帧超时，单独保留待办
```

DXC只用于通用解码核；编码器仍使用cs_5_0。CABAC与滤波标准码表提取自Cisco OpenH264，保留BSD许可；DXC分发带微软/LLVM许可。性能测试仍显示Compute解码明显慢于NVDEC，不将GPU执行等同于硬件视频解码器效率。

解码算术边界伪代码：CABAC level超32767立即失败；反量化先计算正scale，再检查abs(level) <= 2^20/scale，最后相乘，避免畸形码流在乘法/逆变换之前发生有符号溢出。失败只返回GPU错误，不提交成功画面。

## 2026-12-02 联合修复验收结果

编码、解码互通修复完成；测试机192.168.1.101，RTX2080Ti/驱动591.86，Ryzen5 5500，Win10 19045。GPU封装修复条件表达式潜在越界读取；最多16个连续宏块行条带保留压缩CAVLC，使用同slice左/上预测及nC。解码器按字段解析参数集，在GPU执行熵解码、预测、逆变换、去块和NV12封装；CPU只解析头部与提交调度，不做像素或熵解码回退。

- CPU原4354项、90组解码参考（旧45+条带45，各6帧及4种截断）、4段实际NVENC参考通过；90组也经独立FFmpeg严格解码逐像素核验。反量化乘法前边界负例通过；CABAC level另有32767上限保护。
- 101编码52组文件用例，各105轮GPU/CPU码流比较及6帧软件严格解码；9组内存对照各105轮GPU、100轮CPU；1026×4088边界及容量溢出拒绝通过，无DEVICE_HUNG。共享纹理用例为合成上传，不是DXGI桌面。
- 自研压缩720p渐变/噪声与800p渐变各6帧，显式h264_cuvid/NVDEC输出与独立软件及重建参考完全一致。
- 四段真实NVENC（Main三段、Baseline一段）各6帧，Compute驻留/回读各5次预热+6次正式，共88次有效解码及4个GPU截断负例通过；NVDEC也与同一软件参考逐像素一致。最终带算术保护构建再次跑完四段。
- GPU旧45组首次Samples=6通过，条带45组首次Samples=1通过；最后带保护版本两套各Samples=1复测通过，每套540次有效解码及45个GPU截断负例。Samples=1仅验证正确性，不用于性能结论。
- 插件生命周期6项通过。最终显式编译编码8个、解码3个CSO并按源码指纹收集；正常编解码仅使用缓存或内存编译，计时循环不写媒体文件。

| 输入 | 自研CPU全编码 p50/p95 ms | GPU压缩封装完整路径 p50/p95 ms |
|---|---:|---:|
| 1280×720渐变 | 18.2330 / 18.6284 | 35.2646 / 35.8481 |
| 1280×720噪声 | 43.7571 / 46.3040 | 85.6096 / 85.8608 |
| 1280×800渐变 | 20.2278 / 20.8907 | 46.4918 / 47.3243 |

CPU为同算法单线程标量参考；GPU表取gpu-packet完整路径（包含同步和码流回读），每组100正式样本、5预热，CPU对照串行交替执行，不写媒体文件。少量slice引入串行依赖，101上目前慢于CPU。

| NVENC输入 | Compute驻留 p50/p95 ms | Compute回读 p50/p95 ms |
|---|---:|---:|
| nvenc-gradient-720p | 2121.44 / 2121.89 | 2121.20 / 2122.30 |
| nvenc-noise-720p | 4041.69 / 4042.21 | 4042.31 / 4042.36 |
| nvenc-gradient-800p | 2356.50 / 2370.21 | 2356.81 / 2370.65 |
| nvenc-baseline-gradient-720p | 2095.93 / 2096.83 | 2096.37 / 2097.22 |

Compute每模式仅6正式样本，p95不代表长期尾延迟；表含每帧CPU解析、上传、提交及同步。驻留组像素核验回读在计时外，回读组含NV12回读。GetProcessTimes粒度较粗，不从其少量样本推断功耗。此前同机NVENC三组600帧批量进程摊销约0.9073/4.6308/0.9814ms，NVDEC驻留约0.8195/5.1729/0.8861ms；这是吞吐/启动摊销，不能与逐帧p50当作严格同口径比值。当前Compute解码约2–4秒/帧，不适合实时串流。

兼容范围为8位420逐行、Baseline/CAVLC及Main/CABAC的IDR I切片；支持I4x4/I16x16、色度预测和全I去块，CAVLC I_PCM仍兼容。P/B、High/8×8变换、交错、高位深、FMO、CABAC I_PCM和播放器接入未实现。有限样本逐像素通过不等于任意H264码流兼容。

101原生DXGI补测未获得首帧：SSH会话报告无主桌面；切到交互用户并创建动态验证窗后仍连续AcquireNextFrame等待超时（0x887a0027），5秒后明确失败。没有以GDI替代，也未将合成共享纹理通过写成真实桌面通过。临时窗口已关闭、计划任务已注销；原生DLL使用相同修复编码核，C ABI不变，真实DXGI→NVDEC及原厂会话新版复测保留待办。

交付：分发目录`/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`的两套工具、DXC运行库/许可证、插件包及`changlog.txt`；包`gpu-encoder-1.0.0-7d24b81380b3.zip`，4947096字节，SHA-256 `b735562cb56174b54405a767e0a3208661d33f1af8b3f1862a171ee6d5527a08`。清单含当前源码与8/3个匹配CSO，复制后逐文件大小/SHA256核验。仅更新分发产物，未切换61/101正在运行的插件包或原厂会话。

原始报告位于`artifacts/codec-101/joint-repair/`（不入Git）：`packet-matrix.json`、`encoder-nvdec.json`、`nvenc-compute-final.json`、`legacy-final.json`、`bands-final.json`及`native-dxgi.json`。

## 跨设备性能比较约束（2026-12-02）

```text
比较61和101:
  读取报告中的输入、图案、QP、entropy、verification、正式/预热数和计时边界
  同时核对编码器源码版本和slice计划；不同计划禁止推导硬件速度比
  旧720p计划: 80*45个独立宏块任务，各自slice
  当前720p计划: rows=ceil(45/16)=3; slices=ceil(45/3)=15
  每个slice: 单线程顺序处理80*3个宏块，维护重建预测和nC依赖
  使用完整墙钟路径作为结果；GPU细分timestamp仅作瓶颈定位线索
  后续优化改变调度时: 先独立CPU/软件/NVDEC逐像素验收，再在101/RTX2080Ti固定参数做优化前后同机计时
```

已有报告11.2809ms（61旧版）和35.2646ms（101修复版）属于不同调度实现；本轮未改变运行逻辑。

```text
后续验收设备约束:
  测试主机 = 192.168.1.101
  GPU = RTX 2080 Ti
  固定输入、QP、输出位置、预热数、采样数和计时边界
  保存基准与候选版本散列；依次执行，不并发干扰计时
  先检查码流/像素正确性，再比较同机性能
  不向61安排新的测试；历史结果不参与优化前后速度比
```

## RTX2080Ti并行编码L4实现（已确认并验收）

```text
已有声明:
  GpuProbe.intra.output; packetScratch; packetMeta; packetOutput
  CPU intraReference / intraFrame; 当前SlicePlan; 源码指纹缓存
新增定义:
  CooperativeTile { sourcePixels, reconstructedPixels, transformed, quantized, edgePixels }
  MacroblockFragments { rawBits, validBitCounts, failureFlags }
  FrozenBenchmark { executableHash, shaderHashes, inputParameters, timingBoundary }
操作流程:
  冻结现有工具和缓存及参数 -> 基准目录
  每slice调度线程组 -> 按依赖顺序处理宏块/子块
  各lane装载像素与边缘 -> 协作变换/量化/逆变换 -> 组内屏障 -> 重建下一依赖块
  写出与CPU参考布局相同的系数及重建；全局UAV屏障完成后才开始熵阶段
  各宏块并行读取完整系数与邻居nC -> 写独占原始位片段及精确有效位长
  GPU按slice顺序拼header和片段 -> 只在slice末写尾位/对齐
  全slice连续执行防竞争字节转义 -> 长度扫描 -> 有序合并
  每个输出字明确唯一写入者；每次读写先验证容量和地址，失败不输出成功packet
  缓存键覆盖新增头文件、入口和编译参数；普通编码不隐式生成CSO或媒体文件
验收:
  码流与冻结基准及CPU逐字节一致 -> 独立软件/NVDEC逐像素一致
  全部正确性通过 -> 101同机至少3轮交替A/B -> 汇总完整墙钟与p50/p95
  候选无稳定收益或场景明显退化 -> 保留基准；不得仅引用单个最好样本
```

线程组协作第一阶段（已确认）：每slice使用64线程组，宏块仍按光栅顺序；Source384、Output776、Edges64、Work64、Temp64与ChromaDC4在组共享内存。亮度16个块顺序预测，像素lane协作残差/量化/重建，行lane分两遍转置变换；色度每平面4个块并行变换，DC Hadamard与量化后再逆变换。所有lane无条件经过相同组屏障，越界lane仅跳过算术/写入，不提前退出；宏块输出完成使用设备屏障并组同步后再读取邻居。独立CPU算术参考不修改。

并行CAVLC第一版数据布局（已确认方案细化）：FragmentData为每宏块4096字节独占区，FragmentBits每宏块一个有效位长；0表示失败。encode入口一线程一宏块，按已完成系数推导邻居nC，输出无转义、无末尾对齐语义的原始位片段。assemble入口一线程一slice，以32位批次拼接header和有效片段，只在slice末补尾位，再连续转义写Scratch；encode与assemble间UAV屏障。GPU驻留新增两个UAV，原offsets/groupOffsets/compact继续生成最终packet。该阶段先并行化熵计算，slice组装仍有串行部分，按实测收益再决定保留。

有序合并调度细化：每slice一个64-lane线程组，lane处理该slice所属输出word起点+lane、之后步长64；保持跨slice边界word唯一写入者与饱和读取地址。宿主compact调度改为sliceCount组，降低旧单线程逐word复制的串行成本；码流布局不变。

插件打包资源规则补充：缓存文件名包含入口groupOffsets的大写字母，资源白名单允许英文字母大小写、数字、点和连字符，并限制h/hlsl/cso扩展名及普通文件；将最终9个匹配指纹CSO全部纳入包清单，不因入口大小写漏打包。

## RTX2080Ti编码并行优化验收（2026-12-02）

只在192.168.1.101的RTX2080Ti（驱动591.86）测试。每轮基准/候选依次执行，下一轮反转顺序；三种图案各3轮，每个进程5预热+100正式，共18次进程、1890次实际编码/CPU预生成码流比较。固定1280宽、QP26、shared-texture、alternating、gpu/packet/memory，CPU benchmark关闭；测量循环没有媒体写盘。表中分别取三轮p50、p95的中位数，不是挑选最好一次，也不是合并300帧后的分位数。

| 输入 | 基准 p50/p95 ms | 并行版 p50/p95 ms | p50提速 |
|---|---:|---:|---:|
| gradient-720p | 35.1742 / 35.7174 | 6.3282 / 6.4262 | 5.56× |
| noise-720p | 85.5893 / 85.7788 | 25.5834 / 25.8109 | 3.35× |
| gradient-800p | 46.3735 / 47.2107 | 7.8304 / 7.9521 | 5.92× |

所有场景每一轮p50均改善，p95未触发基准×1.05退化阈值；9对A/B的前6帧码流SHA256逐项一致。完整计时包含合成纹理上传/交接、颜色转换、预测/变换/量化/重建、CAVLC/封装、命令提交/fence和有效压缩码流回读；不含独立验证和网络发送。合成输入速度不是原厂串流端到端延迟。

正确性回归：4354项CPU参考通过；52组GPU文件码流各105轮及52段6帧独立FFmpeg严格解码；9组内存CPU对照各105轮GPU/100轮CPU；1026×4088边界105轮、片段容量/slice容量两种故障注入明确返回GPU packet bounds。720p渐变、720p噪声、800p渐变的显式h264_cuvid/NVDEC输出与软件/重建参考逐像素一致。插件6项生命周期通过。独立CPU算术/位流参考未修改。每个已完成回归不因仅报告格式调整而重跑GPU负载。

第一阶段仅组协作已将720p预测/重建诊断时间约26.09ms降到3.62ms；并行CAVLC再将720p渐变熵阶段（含slice组装）约6.7ms降到0.45ms；最终64-lane有序合并继续减少串行复制。阶段数字仅用于定位，完整收益以上表三轮墙钟为准。噪声压缩码流回读仍较重（中间阶段诊断约15ms），其原因/进一步流水线优化未定位；单次观测PCIe为Gen3×8不足以单独解释该耗时。

基准EXE SHA256 `992343a77a5a025bda16ee1440ff3b156f32ab7d4011a94afffcd9dcbb8f4177`；候选EXE `f9d840e07ba9daa09c0381ef64bb20597c083f52b449193d379b0b2c5bc29b03`。报告在`artifacts/codec-101/parallel-opt/reports/packet-matrix.json`和`parallel-benchmark.json`；冻结基准在同级`../baseline`，原始数据/二进制不入Git。

交付：更新分发`withplugin/AASC/Tools/Dx12ComputeProbe`（原生DLL、探针、9个当前指纹CSO、自测脚本和清单）、`Tools/GpuEncoder/gpu-encoder-1.0.0-1857a19c1a60.zip`及根`changlog.txt`。ZIP 4940714字节，SHA256 `9433caaf52205241b6e6621d45fef8047ddd0ffc886f094f295bb283cf2d8932`；包内19个文件和9个CSO均校验，分发文件复制后核对大小/SHA256。修复打包白名单漏掉含大写groupOffsets入口的缓存文件。

限制：本轮只优化编码，Compute解码仍维持前轮约2–4秒/帧；101真实DXGI首帧超时仍待处理，未用合成纹理替代真实采集验收。本轮没有测试61、修改Offline发布状态、升级在线插件/原厂会话或更改C ABI。

## 2026-12-02 首帧诊断判定顺序

```text
创建Duplication成功 ≠ 已取得首帧
获取结果 = AcquireNextFrame(缓存存在 ? 0毫秒 : 100毫秒)
若获取结果为WAIT_TIMEOUT：
  缓存存在 → 返回缓存
  缓存不存在 → 返回空，调用方在约5秒总预算内重试
若获取结果为其他失败：清除缓存并报告错误
仅获取成功后：检查桌面/鼠标元数据，再决定更新或复用缓存
101既有证据：前三次记录为WAIT_TIMEOUT，未进入成功帧过滤
禁止推断：失败调用的零元数据代表真实空帧；动态窗口失败仅由桌面静止造成
后续诊断：活动桌面/实际显示输出/显示状态/驱动；根因尚未确认
```

## 2026-12-02 101输出状态验证

```text
读取交互进程SessionId、线程桌面、活动输入桌面
实测 = 1 / Default / Default
枚举GDI输出、QueryDisplayConfig活动路径、DXGI适配器与输出
按设备名及LUID关联 = DISPLAY1 / NVIDIA RTX2080Ti / 0:74395
实测nameFlags = 2 → friendlyNameForced = true（强制输出且无可检测显示器）
实测 = 显示器名称/路径为空；无Present Monitor；NVIDIA display_active Disabled
测试A = 新版原生采集 + 动态窗口 → 首帧5秒超时
测试B = A + SetThreadExecutionState → 首帧5秒超时
测试C = 既有原生DXGI测试脚本的保持唤醒与显示器唤醒消息 → 首帧5秒超时
独立验证 = D3D11CreateDevice → DuplicateOutput成功 → 5次AcquireNextFrame(200)全部超时
归因边界 = 采集/显示输出侧；未进入编码，仍需有效显示输出恢复后的对照
清理 = 关闭测试窗、释放保持唤醒请求、注销临时任务
后续 = 确认实体屏状态或提供有效虚拟输出 → 复测首帧/缓存/鼠标/编码NVDEC
```

## 2026-12-02 虚拟屏首帧验收与恢复预算草案

```text
实际输出 = GameViewer DISPLAY5，2400×1080，nameFlags=5
采集设备 = RTX2080Ti / DXGI适配器0
短测 = 6帧成功 + 5预热；有效缓存可复用
内存验收 = DXGI真实纹理 → Compute编码 → 命名管道 → 内存码流
解码比较 = h264软件解码 / h264_cuvid硬件解码 → yuv420p framehash
通过条件 = 两端成功退出且6帧像素哈希全部相同；媒体写盘数=0
长测现状 = 1000帧两次均因生命周期累计重建超过3次退出
独立DXGI现状 = 也会ACCESS_LOST；不能将编码器当作失效根因

待确认的新恢复策略（尚未实现）：
  统计 = 总重建数、连续恢复失败数
  可恢复错误 → 连续失败数增加 → 未超预算则清旧缓存/重建
  有效纹理取得且编码完成 → 连续失败数归零，保留总重建数
  连续错误超过预算或首帧等待超过5秒 → 明确失败退出
  验收 = 多次真实ACCESS_LOST后仍完成1000帧；连续故障仍有限退出
```

```text
补充独立恢复验证 = 300次获取 / 115成功 / 175超时 / 10失效
重建结果 = 10次DuplicateOutput均成功；可继续取得画面
清理 = 注销临时任务；未使用的VD显示驱动恢复原禁用；保留GameViewer活动输出
```

```text
原厂虚拟屏能力 = IVirtualMonitor.Add / Remove / AddIfNecessary
原厂桌面调用 = CanAddMonitor许可 → Add → MonitorCount更新
101当前状态 = vdvmd已安装但禁用；Service/Streamer运行；Server未运行
解释 = 支持功能 ≠ 控制端点可用 ≠ 已经创建活动输出
当前真实DXGI验证来源 = GameViewer DISPLAY5，不是vdvmd
```

## 2026-12-02 原厂屏交互控制实测

```text
交互会话1 → IServiceManager.Connect(当前Streamer PID) → Service创建Server
启用已安装vdvmd → IVirtualMonitor.Add返回true → DISPLAY37成为活动原厂屏
输出归属 = Root\vdvmd / LNX0000 / Linux FHD；DXGI采集 = RTX2080Ti适配器0
默认测试失败 = 非DPI感知探针获得2048×1152逻辑尺寸，与2560×1440物理尺寸不符
仅测试子进程HIGHDPIAWARE + 物理模式读取 → 1000帧成功 / 重建0 / fresh2 / cached1003 / pointer299
内存码流 → h264与h264_cuvid各6帧 → 像素哈希全部相同 / 媒体写盘0
按最新要求设置当前原厂屏 = 1920×1080 / 60Hz，回读确认
自动兜底与插件API = 新需求方案，尚未实现，不能将手动Add当作自动策略
```

```text
1080p补测 = 1000正式+5预热 / fresh2 / cached1003 / pointer206 / rebuild0
编码p50/p95 = 20.2853 / 20.4652毫秒
清理 = 注销临时任务；保留原厂驱动/屏幕及Streamer，不改自动策略
```

## 分发后DXGI复测流程（2026-12-02）

```text
在101交互会话加载已安装插件DLL，测试进程使用HIGHDPIAWARE
冷启动auto截图 → 记录实际来源和完整截图耗时（本轮dxgi / 163.8802ms）
显示固定测试窗 → 10次静态截图 → 断言至少一次复用缓存（本轮10/10）
改变窗口颜色 → 比较内存JPEG哈希 → 断言缓存更新
仅移动鼠标8次 → 读取pointerOnly与缓存身份 → 本轮8/8成功且会话未改变
恢复窗口和鼠标 → 释放截图实例
原生探针真实DXGI输入 → 5预热 + 1000正式Compute编码 → 丢弃媒体输出
断言成功、缓存命中、鼠标事件 → 本轮重建0，1920×1080，RTX2080Ti
仅归档JSON/日志 → 核查图片/视频文件数为0 → 注销临时交互测试任务
```

本轮未切换方向/分辨率；不据此扩张模式切换、整机重启或原厂头显接入验收。

## 2026-12-02 内存编码/解码复测伪代码

```text
核对101候选目录manifest大小和SHA，采集CPU/GPU/驱动信息
针对720p渐变、720p噪声、1080p渐变：
  按reference.h生成原色/反色I420六帧 → 720p与已有原始样本SHA核对
  三轮运行当前Dx12ComputeProbe：gpu/packet/shared-texture/memory/cpu-benchmark=on
    5预热+100正式 → 每帧CPU完整编码与GPU包比较 → 记录P50/P95与样本
  既有Compute六帧样本存在 → 核对本轮firstSixSha256 → 软件/NVDEC framehash必须相同
  相同I420内存输入 → NVENC编码6帧写内存 → 软件/NVDEC framehash必须相同
  三轮NVENC编码600帧到null → 记录进程墙钟/CPU/FFmpeg benchmark与实际帧数
  对GPU驻留、GPU解码后hwdownload两种模式：
    预热6帧 → 三轮将内存六帧码流重复100次 → NVDEC解码600帧到null
  所有600帧测试必须退出0、最终progress.frame=600
按三轮中位数汇总；硬件墙钟/600仅表示批量吞吐摊销
保存JSON与文本日志 → 核查没有媒体文件 → 注销临时任务
```

仅192.168.1.101：Ryzen 5 5500（6核12线程）/ RTX2080Ti / 驱动591.86。三种确定性输入：720p渐变、720p噪声、1080p渐变；原色与反色交替，QP26、全I帧。每种Compute/CPU测试3轮，每轮5预热+100正式；GPU逐帧码流与完整CPU参考一致。CPU为自研单线程参考，不代表x264/OpenH264性能。NVENC使用h264_nvenc/p1/ull/constqp26/g1/bf0/lookahead0，每种3轮×600帧；NVDEC用h264_cuvid/cuda，分别GPU驻留及hwdownload到NV12，各3轮×600帧。各路径依次运行，不并发争抢GPU。

表中单位ms/帧，取三轮结果中位数。Compute/CPU是单帧P50，NVENC/NVDEC是进程完整墙钟时间除600（含启动、管道传输），表示批量吞吐摊销而非单帧延迟。Compute/CPU从BGRA输入计入色彩转换，NVENC从等价I420输入开始；不能宣称同路径、同画质或同码率的严格延迟倍数。输入生成在计时前完成，720p两组与已有原始I420逐字节SHA校验一致。

| 输入 | Compute P50 | CPU参考 P50 | NVENC批次均值 | NVDEC留GPU批次均值 | NVDEC回读批次均值 |
|---|---:|---:|---:|---:|---:|
| gradient-720p | 8.1874 | 18.2451 | 0.9284 | 0.8205 | 0.8278 |
| noise-720p | 27.1115 | 44.3664 | 4.6457 | 5.1795 | 5.2114 |
| gradient-1080p | 17.1712 | 42.2948 | 1.7061 | 1.4846 | 1.4873 |

9轮Compute/CPU共900正式帧逐帧码流一致（另45预热GPU packet比较）；27轮硬件性能测试均得到600帧且退出0。新NVENC三组各6帧，及当前Compute输出SHA匹配的720p两组既有码流各6帧，分别用软件h264与NVDEC解码，5组共30帧像素哈希一致。旧Compute样本先比对本轮firstSixSha256，避免把旧版本码流测试算到新版本。1080p Compute本轮验证CPU/GPU码流一致，未另导出该合成码流给NVDEC；前次真实DXGI1080p→NVDEC验证单独保留。报告及临时基准脚本在artifacts/codec-retest-20261202，不提交生成物；媒体写盘0，临时任务AascCodecRetest20261202已注销。本次没有修改生产代码、重启宿主或测试61。

## 61能力状态读取（2026-12-02）

```text
读取本机令牌（不输出）→ 认证GET /plugins → 查询gpu-encoder运行/版本/错误
读取current.json及活动原生DLL哈希 → 与已安装包对应
读取plugin-encoder.log历史会话/首帧/回退 → 区分能力就绪、曾编码和当前活动会话
不启动编码、不修改配置、不将历史首帧报告为本轮端到端验收
```

61只读核查：实际宿主/plugins返回gpu-encoder installed/enabled/running=true、error=null，版本1.0.0-ea515254a1d3；current.json一致，原生DLL SHA256=522f283abde27d24f06c4eb3759e174085b58059be29dd8debab3b47793767ac。历史plugin-encoder.log记录1280×800的AASC d3d12-compute会话及first plugin frame submitted to native transport；也存在一次ObjectDisposedException后的原厂编码器重建记录。当前插件运行不等于当前正在编码，历史首帧提交不等于接收端长时播放验收；本次未启动编码或性能测试、未改61配置。

## 码率控制草案（2026-12-02，未实现）

```text
已有声明 = 固定QP26、全I帧、GPU量化/CAVLC/封装、编码包长度、原厂动态参数分支未转发
新增配置 = {模式, 目标bps, 最大bps, 帧率, 缓冲位数, 最小QP, 最大QP}
新增状态 = {当前QP, 历史帧位数, 复杂度估计, 虚拟缓冲占用, 上次编码时刻, 预算违约计数}
宿主配置 → 校验单位/范围 → 可选会话更新 → 串行锁内更新预算状态
帧前 → 按时间更新缓冲预算 → 结合历史复杂度与占用预测QP → 限幅 → 冻结帧参数
同帧参数 → GPU量化与slice QP字段 → 完整AnnexB包
实际位数 = 包长度 × 8（包含编码头，不含网络协议/FEC）
帧后 → 反馈实际位数 → 更新复杂度/缓冲/滚动码率/下一帧QP
QP上限仍超预算 → 标明目标不可达与越界，不声称硬性CBR
固定QP模式 → 保持原字节与旧接口；可选接口缺失 → 明确不支持动态控制
统计只含标量 → 不增加像素CPU回读、媒体写盘或逐帧日志
```

实现文件、待确认边界与验收见design/dx12-compute-encoder.md中的对应方案；本次没有改编码器代码。

## WebRTC直接媒体源草案与格式核查（2026-12-02）

```text
当前路径 = rtc.offer → NativeVideoBridge → 原厂会话/Client.Core → fMP4 → BrowserPeer拆包 → H264/RTP
拟新增路径 = rtc.offer → 直接媒体源 → DXGI纹理 → Compute → AnnexB帧 → BrowserPeer发送
DXGI纹理格式 = BGRA8
Compute颜色转换 = 全尺寸Y + 半宽半高U + 半宽半高V；8-bit有效样本
编码输出 = H264 Constrained Baseline / 4:2:0 / 当前全I帧
NVDEC验证输出 = NV12（Y平面 + UV交错，仍为4:2:0）
直接帧消息 = {AnnexB, 时间戳及明确时基, 时长, 尺寸, 关键帧}
直接源选中 → 不创建原厂视频会话或Core视频工作进程
音频 = 独立宿主PCM服务 → Opus；信令/认证/输入沿用既有会话
反馈 = 带宽预算/关键帧请求 → 直接源编码会话（待实现码率控制）
停止 = 取消采集/编码/管道 → 释放GPU纹理与会话；队列必须有界
```

本轮只有调用链和格式核查；直接源、直接AnnexB入口与反馈联动尚未实现。

## 视频传输与媒体源分离（2026-12-02，核查及草案）

```text
已实现请求video.start → NativeVideoBridge → WebSocket v2
已实现帧类型 = 1:PCM，2:H264/fMP4，3:JPEG
已实现WPF接收 = PluginSessionClient → NativePlayback → fMP4解析 → 原生解码
拟新增直接编码源 = DXGI纹理 → Compute → H264帧及时间元数据
直接编码源可复用现有WebSocket（fMP4封装），或新增AnnexB消息与客户端解码入口
未来传输选项 = WebTransport数据报/流、原生UDP/RTP或QUIC；均非当前已实现能力
媒体源是否依赖原厂 与 网络选择WebSocket/WebRTC 分别判断
```

未修改传输/编码代码；WebCodecs仅承担客户端编解码，不承担网络传输。

### 直接双传输实现状态（2026-12-02）

此前待确认的直接DXGI/Compute来源现已实现，详见[直接双传输设计](../design/direct-compute-streaming.md)和[伪代码](../spec/direct-compute-streaming.md)。WebSocket/fMP4与WebRTC直帧共用桌面会话；新增可选接口支持动态QP/平均码率反馈。原厂共享纹理IPluginVideoEncoder接口仍固定QP，不能把直接来源的动态控制描述为原厂会话已支持。

```text
直接来源 → DesktopSession + RateControl → fMP4或RTC AnnexB
复杂1080p且QP达到51 → budgetExceeded=true；不保证low300预算
原厂共享纹理来源 → 既有固定QP会话
```


## 2026-12-03 原协议选择策略伪代码

```text
默认true → 旧文件缺字段true / 显式false保留
认证config.set(video.nativeEncoder,布尔) → 校验字段 → 原子保存 → Host代理Configure → 广播权威快照
创建主桌面编码器 → 策略关闭=原厂；开启且提供者可用=Compute；缺能力=原厂并记录原因
Compute初始化/编码失败 → 记录回退原因 → 重建原厂
已有会话 → 不热切换；下次重连再读策略
状态 = 最近选用编码器 + 回退原因 + 编码调用含同步平均/最大耗时，不能冒充当前仍在运行
验证 = 缺字段/false持久化/多控制端广播/缺布尔拒绝 + 61开关两侧均出画和音频
61对照 = 1280×800、Compute接收35ms/原厂17ms；测试完成恢复true
```


```text
2026-12-03 待确认方案，尚未实现
已有声明 = GpuProbe.run、packetRecord、packetRead、NativeSession.shared、NativeEncoderBridge.Submit
新增定义 = 回读计划 { 容量, 预读预算, 实际长度, 状态, 补拷贝长度 }；阶段统计 { 提交数, 等待数, 复制字节, 耗时 }
流程 = 校验预算 → 同次记录编码/元数据复制/有界码流复制 → 提交并等待完成 → 检查状态与实际长度
预算足够 → 只输出实际长度；预算不足 → 保持资源 → 补拷贝剩余段 → 等待完成 → 输出完整码流
非法状态或长度 → 拒绝输出；保持原同步所有权和销毁规则
统计 = 区分GPU阶段、CPU等待、补拷贝及宿主Flush/Release/Encode/Acquire/发送聚合计时
验证 = 同输入码流一致 + 严格解码 + 61同设置前后测试；确认方案后才修改代码
```


```text
用户已确认后的实现约束：
预读初值 = min(容量, max(64KB, 向4KB取整(像素数/4 × 1.5)))
下一帧预算 = min(容量, max(原预算, 64KB, 向4KB取整(实际长度 × 1.5)))；只增长，不逐帧振荡
主提交 = 编码 + 元数据8字节复制 + 预算内码流复制 + 查询时间戳 → 一次完成等待
实际长度 > 预读长度 → 保持资源 → 从预读偏移补拷贝到实际长度 → 第二次完成等待
状态或长度非法 → 拒绝整包，不输出预读无效尾部
探针对照 = staged旧模式 / combined默认模式；非零packet-prefetch-bytes仅用于强制补拷贝验证
动态覆盖 = 同一会话中途切换噪声，验证自动预算增长
严格解码 = packet-stdout二进制管道 → FFmpeg严格解码及I420哈希 → 与CPU重建累计哈希比较；JSON走stderr
统计 = 原主提交等待及补拷贝等待分别保留；复制总字节与有效字节分开；实际CPU事件等待次数不冒充提交数
宿主 = 关闭时记录交接/调用/重新加锁/发送均值，nativeWall包含同步，不称为GPU内核耗时
```


```text
同步优化验收 = CPU参考4391项 + 宿主335项 + 编码/桌面生命周期 + 24组2520帧码流一致 + 400帧严格解码像素摘要一致 + 2种GPU容量错误拒绝
正常提交次数 = 2 → 1；噪声突增 = 按实际长度补齐一次 → 后续使用增长后的预算
61原协议同设置60秒 = 调用均值20.6619 → 20.3291ms；接收/呈现P50均保持34ms；两轮>100ms均0
时序解释 = reacquire约0.0737ms；nativeWall约19.4262ms包含同步与CPU开销；尚未60FPS
兼容回归 = 原厂关闭开关15秒 + Compute WebRTC/fMP4各20秒通过；最终nativeComputeEnabled恢复true
发布 = gpu-encoder-1.0.0-955ccfe39076 + Host973beb8f8a58 → 61及withplugin；SDK保留已验0f6b0dda49c0；EXE不变；101不唤醒
后续 = 预测/熵编码或有界流水线另行优化；不将本阶段完成描述为60FPS已达成
```

### 原协议原厂默认值实施（2026-12-03，用户已确认）

```text
Host启动策略 = 关闭Compute
SDK空状态 / 新RemoteOptions / 旧JSON缺nativeComputeEnabled字段 = false
显式JSON布尔值 = 沿用保存值；其他配置写入不改变此值
客户端初始 / 断线Reset / 权威消息缺字段 = false
WPF复选框初始 = 不选中；提示默认使用原厂，保存后重连生效
config.set = 沿用已有鉴权、原子保存与广播；手动true仍可启用Compute
自测 = 默认关闭、旧字段兼容、true与false重新读取、多客户端广播及客户端重置
部署 = 更新61与分发Host/SDK/RemoteGamepad/WPF；101睡眠不动
```

```text
验收结果 = Host335 + VideoOptions34通过；61重连选择native、开关false、1280×800播放767帧
帧间隔 = 接收与呈现P50 17ms / P95 19ms；>100ms为0
分发 = Host/SDK/RemoteGamepad + WPF0cb22e9adb01逐文件摘要匹配；EXE不变
运行状态 = 61持久化false；独立mediaSource仍compute；101保持睡眠
```
