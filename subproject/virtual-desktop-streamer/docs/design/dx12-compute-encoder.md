# DX12 Compute 编码原型

## NVENC全I码流Compute兼容修复方案（2026-12-02，待确认实施）

用户在四段NVENC输入均失败后要求修复。目标为现有三段Main及一段Constrained Baseline全I输入成功经过DX12 Compute解码，与独立软件解码I420逐像素一致，然后在101与NVDEC按同一码流/输出位置重新测量。此节为改动方案，尚未修改实现。

已对101真实输入运行FFmpeg trace_headers：三段Main的profile_idc=77、entropy_coding_mode_flag=1；Baseline为66/0。四段均为逐行、8位420的IDR I-slice（slice_type=2），首宏块0、每帧单slice，包含SEI，且disable_deblocking_filter_idc=0。当前仅支持固定头、每宏块单slice、I4x4 DC、CAVLC、关闭去块的实现不足；不能只放开SPS校验。具体宏块类型/预测模式仍需在语法实现时核验，头追踪不证明宏块模式分布。

计划文件与职责：

- `tools/Dx12DecodeProbe/stream.h`及新增`parameters.h`、`bit-reader.h`：规范化NAL/RBSP，语义解析SPS/PPS和slice头、边界/尺寸/采样格式验证，处理辅助NAL，建立实际访问单元；输入数据和参数集保持原样，取消用自研Encoder头重建外部测试帧的做法。
- `tools/Dx12DecodeProbe/shaders/decode-core.h`、`decode.hlsl`及新增`entropy-cavlc.h`、`entropy-cabac.h`、`intra-predict.h`、`deblock.h`：按实际slice维护熵上下文与相邻宏块状态，支持本范围帧内预测/残差/量化及去块。CAVLC/CABAC熵解码与重建在Compute执行，CPU仅负责参数解析、索引和提交；参考CPU实现仅用于校验。
- `tools/Dx12DecodeProbe/main.cpp`：上传实际参数和slice数据，按熵依赖及像素依赖分阶段调度，重建后执行有序去块、打包NV12，维护边界/错误与有界等待。外部码流单slice可能较长，废除每个NAL固定4096字节的错误假设，但继续限制总输入、帧数、维度、缓冲区和位读取。
- `reference-test.cpp`、`scripts/build-dx12-decode.cjs`、`scripts/test-dx12-decode-windows.ps1`及新增`scripts/test-dx12-nvenc-decode-windows.ps1`：覆盖真实NVENC输入、固定哈希来源及独立解码参考、旧45组子集、异常/截断、模式与尺寸边界，接入已有npm入口及必要专用入口；缓存指纹包括新增全部shader依赖。

实施先建立通用参数/切片契约和CPU参考，再完成Baseline/CAVLC Compute路径，随后完成当前Main/CABAC路径；Baseline通过只表示阶段成果，四段原始输入均通过才算本轮兼容修复完成。保留原有45组用例，扩充不同预测/宏块/滤波组合与异常输入；非法或尚未支持的语法明确拒绝。单slice熵解码存在顺序依赖，不假定按宏块独立并行；先验证正确性和GPU超时边界，再依据数据优化调度。不得用软件/NVDEC输出替代Compute而宣称修复。

验收：101真实GPU完整解码、每帧像素与独立FFmpeg一致，支持的旧输入不退化，异常输入有界失败；相同NVENC码流分别测Compute/NVDEC驻留与回读，明确进程吞吐与单帧完成耗时的区别。性能循环不写媒体文件；首次验收成功后同步分发工具、清单与`changlog.txt`。本范围为当前全I样本及其明确语法契约，不因通过四段样本宣称通用H264支持。

参考：[ITU H.264规范入口](https://www.itu.int/rec/T-REC-H.264)、[NVIDIA NVENC接口说明](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/nvenc-video-encoder-api-prog-guide/index.html)。当前实际语法证据保存在`artifacts/codec-101/nvenc-inputs/syntax-summary.json`及各trace日志，未把头部观察外推为完整宏块解析结果。

## Compute直接解码NVENC输出（2026-12-02实测）

按用户要求在101直接调用现有Dx12DecodeProbe，输入此前NVENC生成的720p渐变、720p噪声、800p渐变Main码流，参考为已验证的软件I420输出。三组均退出1并返回`SPS outside current encoder subset`。再独立生成720p渐变6帧：沿用p1/ull/QP26/g1/bf0，额外指定`-profile:v baseline -coder cavlc`；FFmpeg识别Constrained Baseline，严格软件解码6帧成功（8294400字节），Compute仍在同一SPS检查处拒绝。

源码证据：`tools/Dx12DecodeProbe/stream.h::parse`将SPS/PPS与自研Encoder生成的头逐字节比较；main在创建GpuDecoder前调用parse。因此这四次失败发生于CPU输入验证，GPU解码没有运行，不能据此判断NVENC码流的Compute解码速度或GPU性能。仅改NVENC为Baseline/CAVLC/全I并不足以满足当前契约。

后续若扩展兼容，需要语义解析SPS/PPS、处理辅助NAL及实际slice/宏块布局，并扩展对应预测、上下文、去块等必要语法；Main/CABAC另需支持。现有GPU核只支持每宏块独立slice、I4x4 DC及固定子集，不能只删除SPS比较就宣称支持NVENC。本轮仅测试与阅读源码，未修改解码器。报告`artifacts/codec-101/compute-decode-nvenc.json`及`compute-decode-nvenc-baseline.json`。

## 101 NVIDIA对照测试（2026-12-02）

用户指定101测试Compute/CPU/NVENC编码及Compute/NVDEC解码，随后授权WOL。历史ARP及remote-gamepad使用文档确认MAC为`30:9C:23:6D:0D:BE`；从192.168.1.39/br0发送UDP7/9子网/有限广播和以太网魔术包后，SSH恢复，ARP再次匹配。主机winblueg2，Windows 10 19045，Ryzen 5 5500（6核12线程），RTX 2080 Ti，驱动591.86；nvidia-smi报告22528 MiB。仅使用独立测试目录，未部署或修改原厂运行程序。

### 编码实测

现有Compute工具每组5帧预热、100正式帧，QP26、交替图案、内存输出。CPU是本原型完整单线程标量编码（含BGRA转换、预测量化、CAVLC），不是x264；混合路径是GPU计算+CPU封装，并包含验证缓冲回读。纯GPU封装在720p渐变下返回`GetDeviceRemovedReason 0x887a0006`：首次与硬解探测并发的数据作废；停止硬解后单独重试共享纹理、再改普通buffer输入均失败，暂不能归因为共享纹理或报告纯GPU速度。

| 输入 | 完整CPU p50/p95 ms | GPU计算+CPU封装 p50/p95 ms | NVENC吞吐 fps / 批量摊销 ms每帧 |
|---|---|---|---|
| 1280×720 渐变 | 18.9889 / 19.4218 | 10.4909 / 10.6117 | 1102.2 / 0.9073 |
| 1280×720 噪声 | 44.9555 / 49.1886 | 32.9126 / 35.2357 | 215.9 / 4.6308 |
| 1280×800 渐变 | 21.1311 / 22.2772 | 11.6187 / 11.8745 | 1019.0 / 0.9814 |

NVENC使用原厂FFmpeg（20240831构建）的h264_nvenc，p1/ull/constqp26/g1/bf0/lookahead0/zerolatency1；从相同图案预生成的I420内存通过stdin输入，不包含BGRA转换。每组先6帧验证，再3轮各600帧，性能输出null，报告三轮进程墙钟吞吐的中位数。进程墙钟含启动、管道复制、上传、编码、清空队列；不是单帧延迟，也不是与CPU同质量比较。每轮新建进程，未扣初始化时间。不同参数/预测/熵编码选择使相同QP不保证相同画质或码率。

### 解码实测

| 输入 | Compute GPU驻留 p50/p95 ms | Compute回读 p50/p95 ms | NVDEC GPU驻留 fps / 批量摊销 ms每帧 | NVDEC回读 fps / 批量摊销 ms每帧 |
|---|---|---|---|---|
| 1280×720 渐变 | 2.3203 / 2.3529 | 2.7610 / 2.7963 | 1220.2 / 0.8195 | 1211.5 / 0.8254 |
| 1280×720 噪声 | 12.1483 / 12.3437 | 12.5533 / 12.7896 | 193.3 / 5.1729 | 193.2 / 5.1766 |
| 1280×800 渐变 | 2.5424 / 2.7372 | 3.0097 / 3.2171 | 1128.5 / 0.8861 | 1143.4 / 0.8746 |

重要限制：两列不是同一码流。Compute使用自研Baseline/CAVLC/独立宏块slice子集；NVDEC使用同图案经NVENC产生的Main码流。自研720p每帧3600 slices在CUVID探测报callback error并停滞，已精确终止测试进程；带xerror的原生H264+CUDA路径又在0帧失败，记录大量MAX_SLICES警告及cuvidDecodePicture的CUDA_ERROR_INVALID_VALUE。警告不是已证明的唯一根因，不把此次结果扩大为NVDEC不支持H264，也不能给出同码流效率比。Compute不能解码本次NVENC Main码流。

NVDEC显式h264_cuvid、hwaccel cuda、hwaccel_output_format cuda，驻留日志输出格式确认为cuda；回读使用hwdownload,format=nv12。同样3轮×600帧和进程墙钟，均完成且无软件回退；小幅驻留/回读差异可能来自批次波动，不用于推断回读更快。NVENC、NVDEC驻留、NVDEC回读三组正式性能测试合计27轮16200帧。三段NVENC输出共18帧经NVDEC下载为I420，与软件H264解码大小/SHA-256完全一致。

Compute三组各100正式帧/输出模式，包含CPU解析、上传、同步和状态检查；驻留模式不包含像素验证回读。另有45组GPU子集自测、9450轮GPU执行、45次截断输入拒绝通过。D3D12 Video Decode查询/创建及D3D11标准H264 profile创建成功，只作为能力证据，不把查询结果计作解码性能。未测功耗，不报告能效比。

报告与临时测试命令保存在`artifacts/codec-101/`；远端`D:/Temp/aasc-codec-101-20261202/`，工具传输包SHA-256一致。计时循环不写视频；6帧夹具及独立像素验证文件在性能计时外生成。生产代码、插件分发和Offline状态均未变更。参照[NVIDIA FFmpeg硬件加速说明](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/ffmpeg-with-nvidia-gpu/index.html)核对CUDA驻留选项。

## 真实采集、原厂编码接入与子集解码（2026-12-02）

用户已明确要求真实DXGI输入、插件向宿主提供编码能力，并让Virtual Desktop原厂桌面会话实际使用该编码器；随后增加DX12 Compute自研H.264解码与专用硬件解码的效率对照。用户已确认实施；当前编码接入和子集Compute解码已通过61实机测试。专用硬件解码对照缺少驱动支持，仍未完成。

原厂1.34.19.0的DesktopStreamer通过IMonitorDuplication.BeginCapture取得共享D3D11纹理，在更新循环复制/缩放到编码器输入，再携带时间戳及桌面元数据提交。优先复用该GPU输入与原厂发送链；独立DXGI采集用于工具验收。原SDK只有宿主向插件提供媒体服务；本次新增可选编码器提供接口，以及宿主注册、会话撤销和版本固定的原厂适配。反编译输出存在混淆名称冲突，最终补丁必须核对原始Cecil签名、token及IL，不能直接依赖反编译名称。

已修改tools/Dx12ComputeProbe的共享纹理和编码核心，新增可复用原生编码会话与真实DXGI输入；src/Plugin.Sdk新增编码契约，src/Plugin.Host/PluginRuntime.cs及新增适配器管理提供者；tools/StreamerPatch新增版本校验的编码接入补丁，插件实现可选提供接口。配置沿用既有管理流程。记录实际选择的编码器、帧数及错误；覆盖静态缓存、仅鼠标变化、模式/方向变化、关键帧、时间戳、背压和卸载。先限桌面H.264，保留原厂路径作为明确回退；当前全IDR固定QP能力不能宣称支持原厂全部码率控制、VR或其他编码格式。实际会话必须观察到插件编码输出进入原厂发送并成功解码，不能以能力标记验收。

解码原型新增tools/Dx12DecodeProbe及构建/Windows测试脚本、npm入口。首阶段只支持现有编码器生成的8位4:2:0 Baseline、全IDR、I4x4 DC、CAVLC、每宏块独立slice、禁用去块的子集。CPU允许解析NAL/SPS/PPS与建立切片索引；GPU执行CAVLC熵解码、反量化、逆变换、预测和重建。CPU解析计入完整耗时；不能把已解码系数上传后的重建耗时称作完整解码。P/B、CABAC及通用外部H.264输入另行扩展，首阶段明确拒绝。

硬件路线先查询D3D12 Video Decode，若不支持则独立探测D3D11VA/DXVA；记录适配器LUID、profile、输出格式、硬件表面和实际后端，拒绝把软件回退算作硬件结果。相同码流、尺寸、输出格式分别测GPU驻留和像素回读路径，预热后至少100帧，报告p50/p95、吞吐、CPU时间及可取得的GPU引擎占用；可靠功耗传感器不可得时不报告能效结论。计时排除文件I/O和正确性比对，包含必要解析、上传、提交与同步；独立解码参考逐像素验收，异常/截断输入必须有界失败。61现有细分GPU timestamp异常未定位，优先用完成fence后的墙钟判定整体性能。


### 本阶段实现与验收

- 原厂EXE固定SHA-256及MVID，保留441289个原元数据行和129699个未改方法体；只在DesktopStreamer创建编码器后包裹主桌面实例。新SDK提供`IPluginVideoEncoder`，宿主注册可选提供者，插件域卸载前同步撤销会话。未启用、初始化失败或运行中失效均保留原厂路径。
- 原厂缩放后的D3D11 BGRA纹理使用同适配器LUID、共享句柄、keyed mutex及D3D11/D3D12共享fence交接。GPU完成颜色、帧内预测、CAVLC和NAL；CPU只接收压缩包，不回读桌面像素。原厂时间戳、元数据和发送链保持原有职责。日志只记录选择、会话建立、首包及失败，不逐帧保存码流。
- `NativeEncoderProbe`持续持有Desktop Duplication及GPU缓存，静态超时立即复用；仅鼠标元数据不覆盖尚未初始化的桌面。方向/尺寸变化和ACCESS_LOST清除整个输入与编码会话，最多重建3次。主显示输出由HMONITOR与适配器绑定；颜色着色器实现旋转逆映射。独立工具不合成光标，原厂接入沿用其渲染光标路径。
- 61实机真实DXGI 1280×800初测100帧p50/p95为7.5365/11.9301 ms，95次缓存复用。方向、分辨率切换分别1000帧，均重建2次并恢复1280×800，缓存938/961次。唤醒显示输出后首次采集恢复，休眠时无有效初帧仍明确失败，不用旧图冒充新会话。
- 原厂回环四通道会话→网页fMP4实际接收60帧，全帧符合自研格式且参考解码与FFmpeg逐像素一致。停用后新会话收到120帧；活动会话中撤销插件后收到71帧连续可严格解码的视频，日志证实转回原厂编码器。此验收覆盖原厂桌面会话及实际接收端；完整实体头显、多显示器和长时游戏并发仍未验收。
- Compute解码输出为GPU NV12字节缓冲，不是已接入播放器的NV12纹理；CPU解析Annex-B及去转义，GPU执行完整CAVLC和重建。45组QP 0/12/26/40/51及边界尺寸通过CPU、FFmpeg、GPU逐像素对照，GPU共9450轮，45次GPU截断拒绝。修复HLSL非短路求值使试探长码字污染读取错误状态的问题。
- 当前D3D12 Video接口查询为E_NOINTERFACE；D3D11VA枚举无标准H264 VLD配置，强制硬件表面输出也失败。没有专用硬件解码耗时，不能比较速度或能效。未安装替代驱动。

最终解码采样：AMD Custom GPU 0405，驱动31.0.14033.2008；SSH会话适配器LUID `0xcd3b98`。每组5次预热、100次采样，输入在内存，计时包含解析、上传、GPU完成等待和状态回读；GPU驻留组的像素验证回读在计时外。

| 输入 | GPU驻留 p50/p95 ms | 含像素回读 p50/p95 ms | GPU驻留平均CPU ms/帧 |
|---|---:|---:|---:|
| 1280×720 渐变 | 9.4213 / 11.5113 | 11.9941 / 12.6970 | 5.9375 |
| 1280×720 噪声 | 41.4088 / 43.4563 | 42.5818 / 45.4492 | 22.5000 |
| 1280×800 渐变 | 11.8137 / 12.9342 | 12.7256 / 13.8907 | 6.8750 |

CPU时间来自GetProcessTimes累计值，精度有限；没有功耗或专用解码引擎负载数据。以上是当前子集和串行实现结果，不代表通用H264性能。性能循环不写盘；验证工具可显式保存样例和报告。当前固定QP全IDR无动态码率控制，P/B与CABAC明确不支持。

实施前需求评审（2026-12-01，待补证据的处理结果见上）：主L6（编码提供契约、解码模块及性能验收），次L7（插件/原厂集成）；必须拆成L4伪代码后实施。证据分别为“原厂会话实际使用”“接入真实dxgi”“解码器与硬件解码效率”。主等级权重6/总权重9×邻层一致性0.9=0.60；评分21/25、16/20、12/20、18/20、12/15，共79/100，结论需补充技术证据。补充项：原厂输入/输出契约尚需核对原始IL，否则存在错误补丁风险；61解码profile/驱动支持尚未实测，需能力探测与创建实际会话，否则可能误记软件回退；原厂客户端可用性和长时会话尚未验证，需真实会话验收，否则无法宣称端到端完成。这些由实施调查解决，不将推测写作成功。

参考：[D3D12解码支持查询](https://learn.microsoft.com/en-us/windows/win32/api/d3d12video/ns-d3d12video-d3d12_feature_data_video_decode_support)、[D3D11硬件解码配置](https://learn.microsoft.com/en-us/windows/win32/medfound/supporting-direct3d-11-video-decoding-in-media-foundation)。

状态：2026-12-01 已验证DX12帧内压缩、无写盘内存编码与完整CPU对照；最新分段耗时见第四阶段，保留I_PCM和文件调试。

用户希望继续无 AMF 的 GPU 编码路线。现有 61 探测表明普通 D3D12 设备可创建，但 D3D12 Video Encode 与 Vulkan Video 在当前系统/驱动不可用。采用 DX12 Compute 的第一阶段验证颜色转换和整数变换；它是自研编码的计算基础，不代表专用编码器可用或已生成 H.264。

第一阶段使用独立命令行原型，输入确定性 BGRA 测试帧，输出 YUV420 平面、4×4 整数变换系数和 JSON 报告。颜色转换固定 BT.709 limited-range，明确整数系数、舍入、裁剪及 2×2 色度采样规则；平面存储先便于逐项校验，编码接入时再选择 NV12 或 I420。整数变换使用独立有符号残差向量，不把颜色转换的直接输出冒充预测残差。CPU 独立参考与已知答案向量作为正确性基线。

已新增 tools/Dx12ComputeProbe/main.cpp、reference.h、shaders/color-convert.hlsl、shaders/transform.hlsl；main 负责真实硬件适配器选择、资源与描述符、提交、fence、回读和结构化报告。拒绝把软件适配器或 CPU 回退记录成 GPU 成功。使用 RAII 释放 COM、事件及资源；错误记录阶段与 HRESULT，等待有界。编译选用本地已有 MinGW 与目标机系统 shader 编译器，cs_5_0 已在61实测通过。

新增 scripts/build-dx12-compute.cjs 和 scripts/test-dx12-compute-windows.ps1，package.json 暴露 build:dx12-compute 与 test:dx12-compute:windows。通过 SSH 在 61 临时目录运行，保留原 Streamer、插件和驱动。只有实际交付可运行原型时才更新分发 changlog.txt。

验收：黑白/原色/渐变/棋盘/固定种子噪声、不同块边界，CPU/GPU 逐项完全一致；非法或奇数尺寸在分配前明确拒绝；变换覆盖正负残差及极值。测试 1280×720、1280×800，预热后至少 100 次采样，分别记录 GPU timestamp（若支持）和包含上传/同步/回读的墙钟 p50/p95。不把该结果标成编码帧率或端到端串流延迟。

阶段顺序：计算内核 → 共享纹理/I_PCM语法基线 → 帧内压缩；后续为真实DXGI接入、流水线与CPU封装优化、P帧/码率控制及游戏并行运行性能。各阶段独立验收。

参考：[Microsoft 描述符](https://learn.microsoft.com/en-us/windows/win32/direct3d12/creating-descriptors)、[Microsoft 多引擎同步](https://learn.microsoft.com/en-us/windows/win32/direct3d12/user-mode-heap-synchronization)。资源状态与 fence 按官方约束实施。

## 实现与验证结果

2026-12-01 实测通过：本地 4,211 项 CPU 参考检查，Windows 61 的 13 组 GPU 用例与 5 组错误输入用例。每组 5 轮预热 + 100 轮采样，全部逐项匹配，共 1,365 轮。真实适配器为 AMD Custom GPU 0405，Win10 19044，驱动 31.0.14033.2008，COMPUTE 队列与 cs_5_0；未启用软件回退。最小 I420 与系数导出也通过已知答案检查。

| 尺寸 | GPU颜色 p50/p95 ms | GPU变换 p50/p95 ms | 上传/提交/回读 p50/p95 ms |
| --- | --- | --- | --- |
| 1280×720 | 0.20068 / 0.45968 | 0.45828 / 0.48268 | 6.4015 / 7.6673 |
| 1280×800 | 0.18632 / 0.50960 | 0.50916 / 0.53544 | 6.4124 / 8.1340 |

CPU参考生成与逐项比较不计入墙钟样本；两类内核使用独立输入，不是完整编码流水线。GPU时间来自队列timestamp，墙钟包含上传内存复制、命令录制、提交、等待和两份结果回读。单次测试受机器并行负载影响，不代表持续串流性能或相对CPU编码的加速比。

实机覆盖黑白/原色/渐变/棋盘/固定噪声/混合色、2×2与非4/8倍数边界、正负极值残差；错误用例覆盖奇数/零/过大尺寸、无效适配器、缺失shader。5秒fence超时及设备移除报告已实现，但未人为制造GPU挂起或移除来实测。Windows PowerShell脚本使用UTF-8 BOM，并在失败时覆盖总报告为失败，避免残留成功报告误导。

本地报告：`artifacts/dx12-compute-61/reports/report.json`；远端独立目录：`D:/msys64/tmp/aasc-dx12-compute-20261201/`。未修改61的驱动、显示模式或现有Streamer插件。

## 第二阶段范围（2026-12-01，已完成基线）

扩展现有原型，新增 `shared-texture.h` 与 `h264-ipcm.h`，调整 main/reference/HLSL、构建与测试脚本。共享模式在相同真实适配器上使用D3D11普通纹理→GPU复制到共享纹理→D3D12 Texture2D读取，两枚单调递增fence分别表示生产完成和消费完成。输入合成纹理仍有CPU上传，只消除API交接的CPU回读；不将此测试称作已经完成DXGI采集集成。

每次提交交替改变颜色及残差，验证同步和资源复用不会读到旧帧。兼容性失败必须报告具体接口/HRESULT；生产插件、驱动与显示模式保持原状。

先自行组装H.264 I_PCM全IDR码流并通过标准解码器逐字节验收，建立SPS/PPS、裁剪、色彩标记和NAL封装基线。I_PCM是标准允许的未压缩宏块，此步不实现压缩，也不能把已有独立整数变换称为已接入编码。压缩阶段仍需预测/量化/CAVLC与重建闭环，后续单独验证。

参考：[Microsoft共享句柄](https://learn.microsoft.com/en-us/windows/win32/api/d3d12/nf-d3d12-id3d12device-createsharedhandle)、[D3D11共享fence](https://learn.microsoft.com/en-us/windows/win32/api/d3d11_4/nf-d3d11_4-id3d11device5-opensharedfence)、[H.264标准](https://www.itu.int/rec/T-REC-H.264)。

## 第二阶段验证结果

2026-12-01 第二阶段实测通过：4,225项CPU参考/位流边界检查；61通过26组GPU用例（13组buffer静态+13组共享纹理交替），每组105轮，共2,730轮逐项一致，另有8组错误输入用例。共享模式在同一AMD Custom GPU 0405上使用Device5/Context4、两个共享fence及BGRA纹理，未进行D3D11→D3D12交接的CPU像素回读。

输出5段H.264 Constrained Baseline I_PCM码流，尺寸为2×2、6×10、18×34、1280×720、1280×800，各6帧。61便携FFmpeg master与本机FFmpeg 9.0.1均严格解码通过，像素逐字节等于CPU参考；BT.709 limited-range/居中色度、SPS裁剪、逐行33.333ms帧时长均核验。额外CPU码流用例覆盖全0/全255 PCM的防竞争字节；截断码流被严格解码拒绝。短裸码流的ffprobe汇总帧率会受探测影响，验收依据VUI及每帧duration，不能仅取r_frame_rate。

| 共享模式尺寸 | GPU颜色 p50/p95 ms | GPU变换 p50/p95 ms | 合成上传/同步/回读 p50/p95 ms | CPU组码流及文件写入 p50/p95 ms |
| --- | --- | --- | --- | --- |
| 1280×720 | 0.14916 / 0.43696 | 0.46816 / 0.48572 | 6.2899 / 8.1891 | 23.2532 / 23.5614 |
| 1280×800 | 0.16284 / 0.48856 | 0.51904 / 0.54360 | 6.4871 / 8.5859 | 26.1435 / 28.0105 |

前3列各100个正式样本，最后一列只有输出码流的6个样本，含CPU参考I420文件写入；不能相加这些分位数作为端到端延迟。720p/800p的6帧文件分别8,337,686/9,264,086字节，I_PCM没有压缩收益。变换内核仍是独立验证，不参与当前I_PCM码流。合成帧仍有CPU→D3D11上传；实际DXGI采集、帧流水线并发、设备移除/挂起，以及压缩算法未在本阶段验收。

报告位于 `artifacts/dx12-shared-61/reports/report.json` 与 `decode-report.json`，CPU码流用例见 `artifacts/dx12-h264-fixtures/`。远端目录为 `D:/msys64/tmp/aasc-dx12-shared-20261201/`；原Streamer/插件/驱动及显示模式未变。

## 第三阶段：DX12 帧内压缩（2026-12-01，已完成验证）

需求：把共享纹理得到的 YUV 直接送入 GPU 预测、整数变换、量化、反量化和重建；CPU 只对回读的量化系数执行 CAVLC 和 NAL 封装。保留 I_PCM 对照模式。

采用每宏块一个独立 IDR slice、I4×4 DC 预测、4:2:0 色度 DC 预测、色度 DC Hadamard、固定 QP（0..51），关闭去块。宏块间独立，宏块内部按标准块序依赖已重建像素。当前不包含 P 帧、码率控制、真实 DXGI 输入或生产串流接入。独立切片有额外码率开销。

验收：标准 FFmpeg 解码与编码器重建逐字节一致；覆盖不同 QP、奇数宏块边界、噪声/渐变/纯色、交替输入；61 实机核对系数和重建以及 GPU 时间。记录实际压缩比、PSNR，不能以 I_PCM 解码成功替代压缩验收。CAVLC 码表使用 minih264 的 CC0 数据并记录来源。


实现文件：`shaders/intra.hlsl` 直接读取颜色转换产生的GPU平面，调用 `shaders/intra-core.h`；`intra-reference.h` 用同一算术源作标量执行比较，独立规范正确性由FFmpeg解码验证。`cavlc.h` 负责上下文、扫描、level转义、零游程及独立切片；`cavlc-tables.h` 仅复用 [minih264的CC0码表](https://github.com/lieff/minih264/blob/fb3fa2faf21d588b39ab68999a919940abe301a5/minih264e.h)，随附 `minih264-CC0.txt`，没有调用外部编码器。编码器测试由 `intra-fixtures.cpp`、扩展Windows脚本与独立解码脚本构成。

内部验证保留每宏块392个系数和384个重建像素；正式串流后可减少重建回读。当前一线程处理一个宏块，独立切片消除跨宏块依赖；这是正确性优先的起点，压缩率和吞吐仍需后续优化。CPU参考、PSNR统计、I_PCM大小计算均不包含在GPU时间中；CPU封装时间包含三个输出文件写入，不称作纯CAVLC内核时间。

## 第三阶段验收结果

2026-12-01 完成：`build:dx12-compute` 通过4,337项标量/位流/已知答案检查；`test:dx12-intra` 的45组压缩夹具（QP 0/12/26/40/51，9种图案）共270帧经FFmpeg严格解码，与重建逐字节一致。

61（Win10 19044、AMD Custom GPU 0405、驱动31.0.14033.2008）完整自测通过45组GPU用例，每组105轮，共4,725轮逐项一致；10组错误输入均明确失败。24段6帧码流含19段压缩与5段I_PCM，在61 FFmpeg master及Linux FFmpeg 9.0.1均严格解码、尺寸/色彩/帧时长/重建SHA-256通过，截断样本被拒绝。压缩覆盖buffer/共享纹理、交替帧、2×2/6×10/18×34/720p/800p、5档QP；保留原26组回归。

CAVLC栈数组和位流器按字节填充后，全部24段输出SHA-256与优化前完全一致。720p渐变CPU封装含写盘p50由94.23ms降到17.77ms，噪声由245.40ms降到71.97ms。独立FFmpeg解码验证重建正确；C++/HLSL共享算术源的逐项比较仅证明执行一致性。

| QP26输入 | 6帧字节 / I_PCM字节 | 大小比 | YUV PSNR dB | GPU帧内核 p50/p95 ms | 上传/提交/回读 p50/p95 ms | CPU封装+写盘 p50/p95 ms |
| --- | --- | --- | --- | --- | --- | --- |
| 1280×720 渐变 | 633707 / 8337686 | 7.60% | 45.45 | 4.4611 / 5.8896 | 13.5054 / 17.3770 | 17.7685 / 18.5014 |
| 1280×720 噪声 | 4646129 / 8337686 | 55.72% | 35.61 | 4.4422 / 5.9207 | 13.3117 / 17.1885 | 71.9724 / 73.8700 |
| 1280×800 渐变 | 702881 / 9264086 | 7.59% | 45.49 | 4.4073 / 6.4501 | 13.1660 / 19.7263 | 19.7637 / 20.5790 |

GPU/墙钟各100个正式样本，CPU文件输出6个样本。墙钟含合成上传、颜色转换、原独立变换对照、压缩核、fence和验证回读；CPU列含CAVLC/NAL及三文件写入，I_PCM大小基线已移出计时。不能相加这些分位数得到端到端延迟。噪声CPU封装仍为瓶颈，全帧内且每宏块独立切片，不能宣称稳定实时串流或专用硬件编码引擎可用。

报告：`artifacts/dx12-intra-61/reports/report.json`、`decode-report.json`；CPU夹具：`artifacts/dx12-intra-fixtures/decode-report.json`。远端：`D:/msys64/tmp/aasc-dx12-intra-20261201/`。验证工具已同步到 `withplugin/AASC/Tools/Dx12ComputeProbe/` 并更新分发 `changlog.txt`；EXE SHA-256 `8618f901e5e2362ef7308a7a078f2cc7bf2d3c5bc2edbb3047803045db250ce3`。原始报告、视频与二进制不入Git；不影响Offline产物状态。

仍待后续实现：真实DXGI纹理/会话变化接入、CPU封装和验证回读优化、帧流水线、P帧、码率控制、硬件解码客户端及游戏并行负载。生产Streamer插件与驱动未修改。

## 第四阶段：内存编码及CPU对照（2026-12-01）

用户确认取消基准测试中的必需写盘，并要求测CPU编码耗时。需求分析沿用 analyze-requirement-level 的 enterprise 模式：主L6（输入/输出与指标契约），次L4（测量边界），范围明确，可开发；必须落实到下列伪代码。两项强证据是“关闭文件输出分别测耗时”和“看看CPU编码需要耗时多少”。风险为把等待当回读、把计时混入校验、把不存在的网络队列记为零。

设计：编码器返回内存packet；输出sink为none/memory/file，保留原 --h264-output 兼容。intra无输出路径默认memory，每轮实际运行CAVLC；文件输出仍只保存6帧以便严格解码。内存模式不打开或创建媒体/参考文件。独立工具尚无网络发送队列（现有WebSocket发送在生产插件中），networkQueueMs=null且networkStatus=not-connected；本阶段不虚构队列，也不扩展生产协议。

CPU对照使用相同的C++标量算法，单线程，不等同于x264/x265：每轮从同一BGRA执行颜色转换、预测/变换/量化/重建及CAVLC，不复用预计算结果；分别记录和测量总耗时，码流与GPU路径逐字节比较。CPU校验与文件IO均在编码计时外。

## 第四阶段验收结果（2026-12-01）

已完成内存编码、可选文件sink及分段计时。`main.cpp` 分开GPU timestamp、上传录制、提交/fence等待、Map/复制和CPU CAVLC；`packet-output.h` 分离packet生成/摘要/文件sink，BCrypt SHA-256验证前6帧与文件一致。新增 `--encode-sink`、`--cpu-benchmark`，兼容旧输出路径；schema 4移除混合CPU封装+写盘指标，网络未接入明确记录null。

本地 `build:dx12-compute` 通过4,347项检查；61完整Windows脚本通过45组原有GPU及4组内存/CPU用例，共5,145轮GPU逐项核验；15组错误输入与24段严格解码通过。4组内存对照各100个正式帧、5轮预热，CPU/GPU packet逐字节一致，内存前6帧SHA-256/大小与文件一致，空工作目录无媒体/参考文件。24段文件SHA-256与前版Windows/Linux严格解码通过的文件完全一致，不重复执行相同码流解码。

硬件：AMD Custom APU 0405，4核8线程，GPU AMD Custom GPU 0405，Windows 10 19044，驱动31.0.14033.2008。CPU数据为同算法C++单线程标量实现，包含每轮重新转换/量化/重建/封装的分配，不代表经过SIMD/多线程优化的通用软件编码器。两条路径串行交替测量，排除校验和文件IO。

| QP26输入 | 完整CPU p50/p95 ms | GPU计算+CPU封装路径 p50/p95 ms | CPU颜色 p50 ms | CPU预测量化重建 p50 ms | CPU整条路径中的CAVLC p50 ms |
| --- | --- | --- | --- | --- | --- |
| 1280×720 渐变 | 56.4859 / 57.9418 | 27.1533 / 30.0173 | 7.6728 | 37.0002 | 11.6837 |
| 1280×720 噪声 | 89.1514 / 92.7906 | 63.4646 / 69.4640 | 5.6135 | 35.0203 | 48.3782 |
| 1280×800 渐变 | 62.6654 / 63.8259 | 29.9425 / 33.4150 | 8.4204 | 41.1875 | 12.9872 |

| 输入 | GPU帧内核 p50 ms | GPU回读复制 p50 ms | Map/CPU复制 p50 ms | GPU路径的CPU CAVLC p50 ms | 文件模式write+flush p50 ms |
| --- | --- | --- | --- | --- | --- |
| 1280×720 渐变 | 4.7001 | 1.9716 | 3.1273 | 12.0685 | 1.8799 |
| 1280×720 噪声 | 4.7223 | 1.9721 | 2.9931 | 48.4863 | 2.2614 |
| 1280×800 渐变 | 5.5332 | 2.1915 | 3.5306 | 13.4203 | 2.1854 |

内存/CPU指标均为100个正式样本；文件写入为独立file运行的6个样本。写入使用三个ofstream的write+flush，参考字节转换在计时前，打开/头部与关闭分别报告；flush并不保证物理介质持久化。两次运行采样数和缓存/负载不同，不用文件/内存总时间差值估计IO；直接看fileWriteFlushMs。实测主要瓶颈仍在CPU CAVLC。

GPU路径总值是同一轮上传/执行/验证数据回读墙钟加CPU封装后统计分位数，不含逐项校验/SHA-256/文件/CPU对照/网络。保留旧独立变换对照和验证缓冲回读，尚不是生产编码流水线。GPU kernel/copy时长已经包含在submitFenceWaitMs内，不能重复相加；各阶段p50之和也不是总耗时p50。

报告：`artifacts/dx12-memory-61/reports/report.json`、`unchanged-bitstreams.json`；CPU身份：`artifacts/dx12-memory-61/cpu-info.json`。远端目录：`D:/msys64/tmp/aasc-dx12-memory-20261201/`。已同步分发工具、README与 `changlog.txt`，EXE SHA-256 `bbf0a020c1b74901f642c5360ae2ea63e8819edf0c3e00a24e437d5d46b27047`。二进制/视频/原始报告不入Git；生产插件和Offline状态不变。

[BCryptCreateHash官方文档](https://learn.microsoft.com/en-us/windows/win32/api/bcrypt/nf-bcrypt-bcryptcreatehash)用于确认Windows哈希对象生命周期；本工具使用非复用SHA对象，完成前6帧摘要后不再追加。

## 第五阶段：GPU CAVLC及NAL封装（已完成）

需求已确认：保持现有H.264独立宏块切片格式，在DX12完成CAVLC、NAL防竞争字节及按序合并，正常路径只回读有效压缩数据，无媒体写盘。CPU继续提交命令并提供静态SPS/PPS。新增entropy=cpu|gpu（兼容默认cpu）、verification=full|packet（默认full；packet仅GPU编码），完整校验保留系数/重建回读，packet仅对最终码流与预生成CPU参考逐字节验证。

每宏块保留4096字节有界临时区，输出长度0表示错误。GPU按256宏块分组扫描长度，再扫描少量组总长生成偏移和总长，合并按32位字归属写入，处理跨切片字节，不允许多个线程覆盖同一字。第一轮提交回读总长/错误码，CPU校验后第二轮提交只复制有效码流；记录两次同步成本，不将其隐藏在校验中。独立变换仅full模式执行。码表由唯一CPU源生成HLSL，保留CC0来源。GPU计时分离熵编码、偏移扫描/合并与码流复制。

验收：CPU/GPU码流字节一致、FFmpeg严格解码一致；覆盖QP0/12/26/40/51、静态/交替、边缘尺寸与高噪声，越界报告失败；61测720p渐变/噪声、800p渐变p50/p95，不承诺速度。仍为合成输入的计算编码原型。

容量依据：合法系数幅度≤32767，单level最坏36位；保守计入384个level、26个16位token、26个9位total_zeros、26×15个11位run_before及128位头/尾，共18,892位，向上取整2,362字节。即使按每两字节插入一个防竞争字节的上界，再加5字节NAL前缀也小于4096；运行时仍检查容量和level，不依赖估算静默截断。

API依据：[Microsoft根描述符](https://learn.microsoft.com/en-us/windows/win32/direct3d12/using-descriptors-directly-in-the-root-signature)允许StructuredBuffer/RWStructuredBuffer直接绑定GPU地址。前缀扫描仅在组内使用GroupMemoryBarrierWithGroupSync；跨调度使用D3D12 UAV屏障。

第五阶段61验收（2026-12-01，QP26，每组5预热100正式，无写盘；同机依次运行，非并发）：

| 输入 | GPU计算+CPU封装 full p50/p95 ms | GPU封装 full p50/p95 ms | GPU封装 packet p50/p95 ms | 完整CPU参考 p50/p95 ms（cpu-full组） |
|---|---|---|---|---|
| 1280×720 渐变 | 26.9066 / 30.0575 | 18.7468 / 22.0822 | 11.2809 / 13.9532 | 57.1093 / 58.3008 |
| 1280×720 噪声 | 65.8878 / 73.5387 | 28.0573 / 31.5622 | 20.1434 / 23.9991 | 91.0360 / 98.3430 |
| 1280×800 渐变 | 29.0183 / 32.9475 | 18.8253 / 23.4448 | 12.2823 / 15.3237 | 63.1412 / 64.8711 |

full保留原系数/像素回读，packet跳过验证回读及独立变换；新旧完整路径差异同时包含GPU熵编码和移除验证开销，不将全部收益归给CAVLC迁移。packet正式帧回读字节p50/p95分别105331/105892、773917/774780、116924/117357，另有8字节状态/长度及诊断时间戳。

CPU基准为本原型相同算法的单线程标量实现。GPU packet组中串行交替测得的完整CPU参考p50/p95分别57.8644/60.2392、124.3015/126.1472、64.1048/65.7413ms；GPU full组为57.5974/59.3241、123.8744/125.5361、63.3460/65.2366ms。噪声场景相邻GPU负载不同，CPU计时变化明显；未测量实时频率，不将该差异归因为CPU算法或时钟变化，不据单组数字承诺稳定帧率。

52组文件码流每组105轮CPU字节比较、52段6帧严格解码通过；9组内存完整CPU对照和1026×4088（65个前缀扫描组）边界内存105轮通过。首帧容量限制8字节的临时着色器返回GPU packet bounds，未输出截断成功码流；原始源码未受注入影响。报告见artifacts/dx12-packet-61/reports/report.json。GPU细分timestamp为诊断用途（部分样本异常低，原因待定位），表中完整耗时来自steady_clock并涵盖两次fence等待。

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

## 2026-12-02：61与101性能数字的可比性澄清

已核对两份原始packet报告：720p渐变均为shared-texture、alternating、QP26、entropy=gpu、verification=packet、5预热+100正式、无媒体写盘；完整gpuPathToPacketMs p50分别11.2809ms（61旧实现）与35.2646ms（101联合修复版）。计时类别相同，但算法/调度版本不同，不构成GPU硬件快慢排名。

旧实现一线程一宏块：1280×720有80×45=3600个独立宏块任务，每宏块一个slice。修复版rows=ceil(45/16)=3，切成15个slice；intra.hlsl和packet.hlsl的主要预测/熵编码阶段每slice仅一个线程，串行处理240个宏块。跨宏块重建预测及CAVLC nC引入依赖，当前正确性实现大幅减少可并行任务，不能充分利用GPU。该结构是性能退化的重要解释，但没有同机同驱动逐项A/B，不能量化其占比或排除驱动/同步等影响。

101诊断timestamp显示预测/重建p50约26.09ms、熵编码6.64ms，颜色转换0.016ms、有序合并0.093ms；这些细分值用于定位，不能将分位数相加当成完整路径，也不与61已标为raw-diagnostic的时间戳作精确硬件对比。正常循环没有视频写盘。

用户随后明确只用2080Ti测试：后续仅在192.168.1.101做优化前后同机对照；波前预测/块内协作、系数分析与可变长位流拼接拆分仍待实施；不能只增大numthreads，必须维护重建像素与nC依赖并继续NVDEC逐像素回归。本轮仅解释现有证据，没有改代码或重新发布二进制。

测试约束补充（2026-12-02）：后续性能与正确性验收限定101/RTX2080Ti；固定输入、QP、采样数、输出位置和计时边界，保留同机基准版本及散列，分别比较CPU、自研Compute及NVENC/NVDEC。61历史报告仅解释过去差异，不再安排61复测。当前仅更新测试约束，没有产生新的实测结果。

## RTX2080Ti编码并行实现（2026-12-02）

用户已确认具体文件和方案。保留最多16个条带slice、相邻重建预测、QP与CAVLC位序；编码输出与冻结修复版逐字节一致。

- `intra.hlsl`/新增`intra-parallel.h`：每slice一个64-lane组，组共享Source/Output/Edges/Work/Temp/ChromaDC。宏块按光栅依赖、亮度4×4块按标准顺序推进；lane协作像素运算与两遍行变换，色度4块并行，所有lane按相同顺序经过屏障。保留原CPU参考；gpu-core.h已有slice调度可直接复用。
- `packet.hlsl`/`gpu-packet.h`：一线程一宏块读取已完成系数及邻居nC，写独占4096字节原始位片段和精确位长；新增assemble入口按slice连续拼header/片段/尾位并统一转义。片段物理补零不进入语义位长，转义状态不在宏块边界重置；两个新UAV与阶段屏障保证可见性，零长度传播失败。最终compact每slice一个64-lane组，输出word仍有唯一写者。
- `main.cpp`/`shader-bytecode.h`/构建脚本：显式编译9个入口，缓存键包括新增头文件。正常编码不写缓存/媒体。原生会话复用同一编码核并重建DLL，C ABI保持。
- 自测新增同机A/B脚本与npm入口，原矩阵增加两种容量故障和可选显式NVDEC；打包白名单支持入口大小写，完整带入9个缓存。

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

## 2026-12-02 首帧失败证据说明

核对既有101日志与代码：主显示器匹配到DISPLAY1，DuplicateOutput成功，记录的前三次AcquireNextFrame均返回0x887a0027（WAIT_TIMEOUT）；原生调用方最多等待约5秒取得第一张有效纹理，无缓存时失败。失败发生在鼠标帧过滤之前，不能归因为过滤了这三帧；失败调用的零初始化元数据也不能证明收到空画面。交互用户与动态窗口仍失败，静态桌面不是已证实的唯一原因。活动桌面、显示输出映射、显示状态及驱动仍需诊断；本次只复核既有证据，未改代码或重新实测。

参考：[Microsoft AcquireNextFrame](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/nf-dxgi1_2-idxgioutputduplication-acquirenextframe)。

## 2026-12-02 101首帧实机诊断

仅101/RTX2080Ti复测：交互会话1的线程桌面与输入桌面均为Default，当前1920×1080主屏DISPLAY1与NVIDIA适配器0的LUID一致（0:74395）。QueryDisplayConfig报告唯一活动路径的nameFlags=2，即friendlyNameForced=1；显示器名称、设备路径及EDID标识为空，当前PnP Monitor枚举无匹配项。此状态表示强制输出但未检测到显示器；NVIDIA display_active=Disabled，安装的GameViewer/Oray虚拟输出均未附着桌面。不能因AttachedToDesktop=true就认定输出有可采集画面。

相同新版NativeEncoderProbe在动态窗口、SetThreadExecutionState保持唤醒，以及既有test-native-dxgi-windows.ps1显示器唤醒消息三种测试中均无首帧。另建临时纯D3D11/DXGI诊断探针，绕过全部编码与过滤逻辑，DuplicateOutput成功而5次200ms获取全部WAIT_TIMEOUT，进一步将故障范围缩至显示输出/驱动采集侧。强制无显示器输出是已确认异常环境，恢复有效实体或虚拟输出后的因果对照尚待执行；未据此宣称已修复或排除所有驱动原因。

报告：artifacts/codec-101/firstframe-diagnosis/。临时任务已注销，测试窗口已关闭，保持唤醒请求已释放；未改显示拓扑、生产程序或分发产物。

参考：[Microsoft friendlyNameForced定义](https://learn.microsoft.com/en-us/windows/win32/api/wingdi/ns-wingdi-displayconfig_target_device_name_flags)、[NVIDIA display active定义](https://docs.nvidia.com/deploy/nvidia-smi/)。

## 2026-12-02 有效虚拟屏恢复与持续采集方案

用户启用虚拟屏后，101的活动主输出变为GameViewer DISPLAY5（2400×1080），EDID友好名称S2719DGF，nameFlags=5；该名称来自虚拟驱动，不能当作实体屏接入证据。DXGI仍在RTX2080Ti适配器0上成功DuplicateOutput并获得桌面帧。NVIDIA display_active仍为Disabled，因此该字段不能作为虚拟桌面可采集与否的唯一判据。

短测6帧成功，fresh=4/cached=7（含5预热）、无重建，编码p50/p95=27.3647/28.1421ms。另一次真实DXGI→自研编码→命名管道内存→FFmpeg h264/h264_cuvid解码，6帧framehash逐帧一致；2850486字节码流仅保存在内存，媒体文件写入为0，fresh=1/cached=10，编码p50/p95=27.9133/29.1113ms。此为静态桌面正确性验收，非动态视频质量或原厂会话验收。

两次现有1000帧测试均因第四次ACCESS_LOST退出；独立纯D3D11/DXGI长测在16次获取中11次成功、4次WAIT_TIMEOUT、1次ACCESS_LOST，说明失效不依赖编码。首帧障碍已随有效虚拟输出恢复，持续采集尚未完成。

待用户确认的代码方案：native-session.cpp将生命周期累计3次重建上限改为连续失败预算，取得有效纹理且编码成功后重置；总重建统计单独保留，连续失败/首帧等待仍有限制，不返回旧会话缓存。dxgi-input.h补充失效与输出状态日志；test-native-dxgi-windows.ps1补充持续采集验收信息。仅101测试，至少1000帧并确认跨多次失效恢复，继续NVDEC逐像素验收。

本轮环境操作：尝试启用原有Virtual Desktop Monitor驱动，原厂虚拟屏端点不存在；未重装服务。服务与自带MSI版本均为1.18.58，不能将其与Streamer 1.34.19不同认定为不匹配。用户改回虚拟屏后曾再次启用该驱动，但实际出帧来自GameViewer；测试完成后将未使用的Virtual Desktop Monitor恢复为原先禁用状态，保留用户启动的Streamer与GameViewer虚拟屏。报告位于artifacts/codec-101/firstframe-repair/。

补充恢复验证：独立DXGI探针完成300次获取（115次成功、175次WAIT_TIMEOUT、10次ACCESS_LOST）；10次DuplicateOutput重建全部成功。可恢复失效不应计入整个生命周期终止阈值的方案已有实测依据，生产代码尚未修改。临时测试任务已注销，报告已归档。

## 2026-12-02 原厂虚拟屏能力核对

本地1.34.19原厂契约IVirtualMonitor明确提供Add、Remove、AddIfNecessary，DesktopStreamer根据CanAddMonitor/MonitorCount调用；因此原厂本身具有虚拟显示器功能。101已安装vdvmd驱动（Virtual Desktop Monitor），本次只读检查其仍为原禁用状态22，Service/Streamer运行而Server未运行。此前端点不可用表示原厂控制链尚未打通，不能描述为产品不支持虚拟屏；当前已验收画面来自GameViewer DISPLAY5。未启用/切换输出或修改代码。

## 2026-12-02 原厂vdvmd实机验证

101交互会话通过IServiceManager.Connect使原厂服务创建Server，IVirtualMonitor.Add返回true。活动输出DISPLAY37、Root\vdvmd、LNX0000/Linux FHD，DXGI仍由RTX2080Ti适配器0采集。2560×1440持续1000帧通过，fresh=2、cached=1003、pointerEvents=299、rebuilds=0，编码p50/p95=29.9879/35.8775ms（计数含5预热，分位数仅1000正式帧）。原始测试因探针DPI非感知得到2048×1152而失败；设置仅测试子进程HIGHDPIAWARE并读取物理模式后通过，尚未修改生产探针。

真实DXGI→自研编码→内存管道→h264/h264_cuvid各6帧，像素哈希全部相同，3697120字节码流没有媒体文件写入。先前临时NVDEC脚本逻辑尺寸读取导致管道连接超时，改用物理模式后通过。当前屏已按用户要求设置1920×1080/60Hz。报告归档artifacts/codec-101/vendor-monitor/，保留失败记录。上述是手动原厂Add测试，自动无屏兜底和插件控制接口另见virtual-monitor-control设计/伪代码，尚未实现；模式切换、重启和原厂会话自研编码接入均未据此验收。

- 1080p补测：1920×1080、60Hz，1000正式+5预热通过；p50/p95=20.2853/20.4652ms，fresh=2/cached=1003/pointerEvents=206/rebuilds=0。临时任务AascVendorMonitor20261202已注销，保留原厂虚拟屏和用户Streamer；报告vendor-monitor/native-1080。

## 2026-12-02 分发后DXGI复测

仅101/RTX2080Ti、原厂DISPLAY49 1920×1080实测。从已安装remote-gamepad.dll加载截图实现，在交互会话验证冷启动、静态缓存、桌面变化和仅鼠标变化；冷启动返回dxgi（163.8802ms），10次静态全部复用同一会话缓存（7.2011–7.8255ms），8次pointerOnly均成功返回；窗口颜色变化替换缓存并改变哈希。原生DXGI→Compute连续1000正式帧通过，p50/p95=16.9909/24.6461ms，fresh=1、cached=1004、pointerEvents=203、rebuilds=0（计数包含5预热）。截图耗时含JPEG编码，原生耗时含采集与编码，均不是纯DXGI耗时。

沿用npm test:dxgi:windows与test:native-dxgi:windows。本轮临时测试脚本仅跳过截图文件保存，保留尺寸/哈希验证；未修改生产代码，未切换显示模式，未重启Streamer，未测试61。报告artifacts/dxgi-retest-20261202；媒体文件0，临时任务已注销。

## 2026-12-02 编码与硬件解码再次对照

仅192.168.1.101：Ryzen 5 5500（6核12线程）/ RTX2080Ti / 驱动591.86。三种确定性输入：720p渐变、720p噪声、1080p渐变；原色与反色交替，QP26、全I帧。每种Compute/CPU测试3轮，每轮5预热+100正式；GPU逐帧码流与完整CPU参考一致。CPU为自研单线程参考，不代表x264/OpenH264性能。NVENC使用h264_nvenc/p1/ull/constqp26/g1/bf0/lookahead0，每种3轮×600帧；NVDEC用h264_cuvid/cuda，分别GPU驻留及hwdownload到NV12，各3轮×600帧。各路径依次运行，不并发争抢GPU。

表中单位ms/帧，取三轮结果中位数。Compute/CPU是单帧P50，NVENC/NVDEC是进程完整墙钟时间除600（含启动、管道传输），表示批量吞吐摊销而非单帧延迟。Compute/CPU从BGRA输入计入色彩转换，NVENC从等价I420输入开始；不能宣称同路径、同画质或同码率的严格延迟倍数。输入生成在计时前完成，720p两组与已有原始I420逐字节SHA校验一致。

| 输入 | Compute P50 | CPU参考 P50 | NVENC批次均值 | NVDEC留GPU批次均值 | NVDEC回读批次均值 |
|---|---:|---:|---:|---:|---:|
| gradient-720p | 8.1874 | 18.2451 | 0.9284 | 0.8205 | 0.8278 |
| noise-720p | 27.1115 | 44.3664 | 4.6457 | 5.1795 | 5.2114 |
| gradient-1080p | 17.1712 | 42.2948 | 1.7061 | 1.4846 | 1.4873 |

9轮Compute/CPU共900正式帧逐帧码流一致（另45预热GPU packet比较）；27轮硬件性能测试均得到600帧且退出0。新NVENC三组各6帧，及当前Compute输出SHA匹配的720p两组既有码流各6帧，分别用软件h264与NVDEC解码，5组共30帧像素哈希一致。旧Compute样本先比对本轮firstSixSha256，避免把旧版本码流测试算到新版本。1080p Compute本轮验证CPU/GPU码流一致，未另导出该合成码流给NVDEC；前次真实DXGI1080p→NVDEC验证单独保留。报告及临时基准脚本在artifacts/codec-retest-20261202，不提交生成物；媒体写盘0，临时任务AascCodecRetest20261202已注销。本次没有修改生产代码、重启宿主或测试61。

## 2026-12-02 61已安装Compute能力核查

61只读核查：实际宿主/plugins返回gpu-encoder installed/enabled/running=true、error=null，版本1.0.0-ea515254a1d3；current.json一致，原生DLL SHA256=522f283abde27d24f06c4eb3759e174085b58059be29dd8debab3b47793767ac。历史plugin-encoder.log记录1280×800的AASC d3d12-compute会话及first plugin frame submitted to native transport；也存在一次ObjectDisposedException后的原厂编码器重建记录。当前插件运行不等于当前正在编码，历史首帧提交不等于接收端长时播放验收；本次未启动编码或性能测试、未改61配置。

## 自研Compute码率控制建议（2026-12-02，仅方案）

用户询问如何加码率控制，本轮仅分析并记录方案，尚未授权实现。当前VideoEncoderConfiguration只有Qp（默认26），NativeSession/GpuProbe按创建时QP工作；NativeEncoderBridge动态参数分支0x0602153F直接返回，不能把上层码率设置视为已应用。

第一版建议目标平均码率+VBV式虚拟缓冲预算，保留固定QP模式与H264全I帧。新增目标bps、最大bps、帧率、缓冲容量、QP范围和统计；运行中修改通过可选接口/新原生导出，保留旧插件契约。HostVideoEncoders包装代理也须转发可选接口。原厂参数来源/单位需先核对，不能猜测混淆字段；如增加远端配置，复用config.set持久化/权威广播/初始化补发，不新增HTTP配置接口。

每帧编码前依据当前复杂度估计、历史实际位数与缓冲占用选择QP；量化和slice header使用同一份帧参数快照，避免码流声明QP与实际量化不一致。帧后按包括SPS/PPS/AnnexB在内的编码字节数反馈，调整下一帧QP并限制正常变化速度；场景突变允许更快纠偏。缓冲按真实时间补充/消耗预算，初版可调2–4帧容量，不引入等待或lookahead；若时间戳单位未经确认，先用明确的目标帧率，不能直接解释不明单位的Timestamp。

码率控制器在CPU只处理帧大小/时间/QP等标量，图像、预测、量化、熵编码仍在GPU；不新增像素回读或媒体写盘。简单QP反馈无法保证每个窗口或每帧严格限额，首版名称应为目标平均码率/VBV预算，不能宣称严格CBR或网络发送限速。QP达上限仍过大时报告预算违约；重编码、丢帧、降帧率/分辨率需单独定义策略，避免悄悄破坏时序。网络头/FEC开销另计。P帧作为后续提高低码率压缩效率的工作。

拟修改文件：src/Plugin.Sdk/IPluginVideoEncoder.cs（配置、可选动态更新与统计）；src/Plugin.Host/HostVideoEncoders.cs、NativeEncoderBridge.cs（转发配置与动态更新）；plugins/GpuEncoder/GpuEncoderPlugin.cs（能力/原生接口）；tools/Dx12ComputeProbe/native-session.cpp、gpu-core.h、gpu-packet.h（每帧QP快照），新增rate-control.h；核对shaders/intra.hlsl与packet.hlsl的QP传递，按需要修改；tests/GpuEncoderTests/Program.cs与Windows验证脚本。代码前需按AGENTS.md提交具体方案并获得确认。

仅101/2080Ti验收：固定QP输出回归、QP变更后的CPU参考/NVDEC解码一致、静态/噪声/场景切换、目标码率升降、异常时间间隔、QP饱和、旧插件兼容。统计滚动1秒/5秒码率、最大帧、缓冲越界、QP、画质和新增耗时；目标不可达须标明，不能给所有内容统一承诺误差界。61本轮不做性能测试。

参考：[NVIDIA NVENC编程指南](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/nvenc-video-encoder-api-prog-guide/index.html)说明低延迟CBR与小VBV，以及同会话动态重配置；这里借鉴控制目标，实际Compute控制器需自行实现，不调用NVENC或AMF。

## WebRTC直接DXGI/Compute路径与像素格式（2026-12-02，方案）

当前rtc.offer仍创建NativeVideoBridge，启动原厂本机会话/Client.Core工作组件，取得PCM/fMP4后交给WebRtcBridge；BrowserPeer使用FragmentedMp4Reader还原H264样本，再SendVideo发送。启用自研编码插件替换原厂编码器，并不会自动绕过该原厂媒体获取链。WebRTC传输协议本身不要求原厂会话。

可新增直接媒体源：同一进程内DXGI持久采集→D3D11共享BGRA纹理→DX12 Compute H264→带帧边界、时间戳、尺寸、关键帧标志的AnnexB包→BrowserPeer→RTP/SRTP。增加直接AnnexB输入，不绕fMP4封装/拆包；仅压缩码流回读并通过现有进程管道，不回读原始画面。音频改接已有独立宿主音频服务→PCM→Opus；其当前实现仍使用原厂LoopbackCapture对象，但不必启动原厂视频传输。输入控制复用宿主会话；无需原厂视频会话不等于插件脱离Streamer进程或虚拟屏驱动。

拟改RemoteGamepadPlugin.cs、WebRtcBridge.cs、BrowserMedia/Program.cs与BrowserPeer.cs，新增可替换直接媒体源及原生DXGI会话API（native-session.cpp当前DXGI路径只暴露为测试探针，生产导出只接受共享句柄）。补齐停止/重连、界面能力判断（直接模式不依赖Core/FFmpeg）、帧率与有界队列、SPS/PPS/profile/level协商、PLI/关键帧和码率反馈；与前述码率控制方案结合。当前鼠标事件处理已验证，独立硬件光标合成仍需单独定义。仅方案，未修改生产代码。

格式核查：shared-texture.h固定DXGI_FORMAT_B8G8R8A8_UNORM；color-convert.hlsl/reference.h把每2×2像素的色度汇聚为一组U/V，逻辑I420平面，样本数width×height×1.5（GPU中间用int32存储8-bit有效值）；h264-ipcm.h SPS为Constrained Baseline，输出8-bit H264 4:2:0。不是4:2:2。NVDEC验证的NV12也是4:2:0，与I420差别是UV交错/分平面布局。WebRTC兼容依据：https://www.rfc-editor.org/info/rfc7742/ 。

## 插件视频传输选择（2026-12-02）

现有插件除WebRTC外，已实现认证WebSocket v2视频：video.start→NativeVideoBridge→kind=2二进制H264/fMP4；kind=1为PCM、kind=3为JPEG。WPF PluginSessionClient接收并交NativePlayback的FragmentedMp4Reader和原生解码。当前这条视频媒体源仍经过原厂本机会话，不能因为客户端使用WebSocket就称服务端绕过原厂。

可新增WebSocket+带时间戳AnnexB帧（原生解码或浏览器WebCodecs）、WebTransport+WebCodecs，或面向原生客户端的UDP/RTP、QUIC。WebCodecs是编解码API，不是传输协议；WebTransport有可靠流与不可靠数据报，需处理分帧/重组/丢包/音画时序等应用逻辑。现有WebSocket基于TCP，丢包恢复会影响后续数据交付，不能用改成裸H264就保证最低延迟。按当前代码改动量，先复用WebSocket传输验证直接DXGI/Compute输出更容易；浏览器的H264支持、安全上下文和硬件解码选择需运行时检测。协议依据：https://www.rfc-editor.org/rfc/rfc6455.html 、https://www.w3.org/TR/webcodecs/ 、https://www.w3.org/TR/webtransport/ 。本轮仅分析，未实现新传输或改变当前默认路径。

### 直接双传输实现状态（2026-12-02）

此前待确认的直接DXGI/Compute来源现已实现，详见[直接双传输设计](../design/direct-compute-streaming.md)和[伪代码](../spec/direct-compute-streaming.md)。WebSocket/fMP4与WebRTC直帧共用桌面会话；新增可选接口支持动态QP/平均码率反馈。原厂共享纹理IPluginVideoEncoder接口仍固定QP，不能把直接来源的动态控制描述为原厂会话已支持。

```text
直接来源 → DesktopSession + RateControl → fMP4或RTC AnnexB
复杂1080p且QP达到51 → budgetExceeded=true；不保证low300预算
原厂共享纹理来源 → 既有固定QP会话
```


## 2026-12-03 原协议 Compute 默认开启开关

新增可选IHostNativeEncoderSettings，由HostMediaHub代理NativeEncoderBridge策略。RemoteOptions.nativeComputeEnabled默认true，OnDeserializing兼容旧配置缺字段，false显式保留；认证config.set(scope=video.nativeEncoder)原子持久化并广播，初始化补发，native.encoder.status读取最近选择/回退原因及编码调用统计。仅新主桌面编码器读取策略，既有会话不热切换。也适用于借用原厂链路的native来源；独立DXGI/Compute保持原来的mediaSource。WPF入口和显示布局详见客户端design/video-transport-and-pacing.md。

61同尺寸1280×800回环：Compute调用含同步平均21.7345ms、接收P50 35ms；原厂接收17ms。两轮客户端为软件解码，不能视作NVDEC结果或纯GPU内核基准。用户要求默认开启，测试后已恢复开启。


## 2026-12-03 原协议同步优化方案（尚未实现）

已确认编码完成与精确长度码流复制分别提交和等待。拟将元数据与有界码流预读合并到一次提交；实际长度超过预读预算时，在资源不复用的前提下补拷贝剩余部分。保持QP、尺寸、码流算法、SDK/ABI及资源所有权契约；新增分阶段统计，不能以总等待冒充GPU计算时间。具体文件、验收及风险见task/2026-12-03_原协议Compute同步优化.md。代码修改待用户确认；61同设置前后对照，101保持睡眠。


### 2026-12-03 同步优化实机结果

已实现有界预读合并提交，预算不足补拷贝剩余段；默认combined，保留staged探针对照和强制预算测试。SDK/ABI、H264算法、QP26和分辨率保持原契约，正常运行没有媒体写盘。

61同版本WPF、1280×800原协议各60秒：调用平均20.6619→20.3291ms（约减少0.33ms）；接收P50仍34ms、P95仍35ms，呈现P50仍34ms、P95仍36ms，两轮>100ms均0，未达到60FPS。新版关闭汇总：交接0.0974ms、Encode调用20.2492ms、重新加锁0.0737ms、发送0.1619ms、nativeWall19.4262ms；nativeWall包含同步和CPU工作，不能称为纯GPU时间，也不能将同一帧重叠指标相加。

探针24组×105帧均与CPU参考码流一致，4组×100帧经FFmpeg严格解码后与CPU重建I420累计SHA256一致；噪声突增触发一次补拷贝，固定4字节预算每组100次补拷贝；两种GPU容量故障均拒绝输出。每帧正常提交2→1。三轮交替顺序对照的单轮P50中位数：渐变18.8267→18.9068ms（基本持平），噪声37.1160→33.1180ms；GPU阶段也随APU运行状态变化，不能把全部差值归因于去掉CPU等待。旧第二次等待约0.4439/0.5556ms，新正常路径为0。

原厂开关15秒、Compute WebRTC/fMP4各20秒通过；呈现P50分别17/17/19ms，全部>100ms为0。插件1.0.0-955ccfe39076、Host973beb8f8a58已更新61及分发目录，原EXE保持，SDK使用61已验证的0f6b0dda49c0；101保持睡眠。报告artifacts/sync-20261203。下一阶段应优化预测/熵编码计算或另评估有界流水线，不能继续把约30FPS归咎于重新加锁。

### 2026-12-03 当前默认策略修订：原厂编码

用户确认以本节替代此前默认开启策略。Host 启动、SDK 空状态、RemoteOptions 新配置及缺字段旧配置、客户端初始和重置均默认关闭 Compute。明确保存的 true/false 仍由宿主决定；WPF 提示默认使用原厂，并保留手动 Compute 入口。新会话生效，既有会话需重连；独立 DXGI 来源仍按 mediaSource 选择。61 已保存关闭，101 保持睡眠。

完成验证：Host 335 项、客户端设置 34 项、Host/SDK/RemoteGamepad 与 WPF 构建通过。61 新版 WPF 0cb22e9adb01 原协议15秒播放767帧，1280×800，接收/呈现 P50=17ms、P95=19ms，>100ms=0；状态 nativeComputeEnabled=false、lastEncoder=native。Host/SDK/RemoteGamepad 及 WPF 已更新61和分发目录并逐文件校验，原厂EXE不变，101保持睡眠。报告 artifacts/vendor-default-20261203。
