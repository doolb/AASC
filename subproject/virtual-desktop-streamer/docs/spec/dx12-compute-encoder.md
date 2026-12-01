# DX12 Compute 原型伪代码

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
