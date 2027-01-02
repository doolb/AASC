# 正式服务端 GPU 推理接入（桌面与移动）

## NVIDIA 专用 v3-nvidia-warp 内核、显存分层、GPU 采样与详细性能分析（2027-01-02）

- **内核体系重构（不改动 Android）**：
  - 保留 `v2-intel-subgroup`（`llm_q4_gemv_v2.comp`、`llm_q4_gemm_v2.comp`），Intel GPU 默认启用并作为其他支持 Subgroup 能力的桌面 GPU 兼容内核，不改变既有精度与性能。
  - 删除针对骁龙 835 Adreno 540 设计的旧版 `v3-uvec4`（`llm_q4_gemv.comp`、`llm_q4_gemm.comp` 及对应构建/选核/测试引用；历史性能记录保留在 `3rd/mnn-llm-test/vk_llm/BENCHMARK.md` 并标注旧版）。
  - 新增 NVIDIA 专用 `v3-nvidia-warp`（版本号直接复用 `v3`，不新增 v4），针对 Pascal（P106-100）等 32 线程 Warp NVIDIA GPU 专项优化，不假设 Tensor Core 或 FP16 快于 FP32，纯 Vulkan Compute 实现，同时支持 Windows x64 与 Linux x64。
- **选核与回退策略**：
  - 支持 `AASC_LLM_KERNEL=auto|v2|v3` 与服务端远端配置项 `llm.desktopGpuKernel`（初始化参数优先于环境变量，默认 `auto`）。
  - `auto`：NVIDIA（`0x10de`）且支持 Compute `subgroupSize == 32` 与 `BASIC | ARITHMETIC` 时启用 `v3-nvidia-warp`；若能力不足或管线创建失败则回退 `v2-intel-subgroup` 并记录 `fallbackReason`。Intel 与其他支持 Subgroup 的桌面 GPU 默认启用 `v2-intel-subgroup`。
  - 显式选择 `v3` 或 `v2` 但硬件/驱动不支持时明确报错并说明原因；`v2` 也不支持时直接报错，不再回退旧 `v3-uvec4`，绝不静默回退 CPU。
- **显存分层与 GPU Penalty + Top-K 采样**：
  - 消除独显 PCIe BAR1 未缓存回读瓶颈：`buf_logits_` 改为纯 `DEVICE_LOCAL` 显存；Host→GPU 上传缓冲使用 `HOST_VISIBLE | HOST_COHERENT`，GPU→Host 回读缓冲优先使用 `HOST_VISIBLE | HOST_COHERENT | HOST_CACHED`。
  - 新增 `llm_logit_penalty.comp` 与两阶段 `llm_topk.comp`：将最近窗口（≤256 token）的 `repetition_penalty / presence_penalty / frequency_penalty` 直接在 GPU 显存施加到 `buf_logits_`，再在 GPU 并行规约选出 Top-K（`K ≤ 128`）候选 `(token_id, score)`，每 token 仅回读约 `1 KiB` 到 `HOST_CACHED` 内存；CPU 端保留完整 `Temperature + Top-P + RNG`（支持固定 `seed`）采样语义。仅 `--verify` 数值校验时通过 `vkCmdCopyBuffer` DMA 完整回读 248,320 logits。
- **`v3-nvidia-warp` 着色器与同步优化**：
  - `llm_q4_gemv_v3_nv.comp`：4 Warps/WG（128 线程，打满 Pascal SM Occupancy），Shared Memory 缓存输入向量 `X` 消除多行重复访存，每 Group-64 仅读 1 次 `Wzs` 与 1 次 `scale/zero` 乘加，合并访存 + Warp `subgroupAdd` 归约。
  - `llm_q4_gemm_v3_nv.comp`：4 Warps/WG + Shared Memory 输入分块复用 + `subgroupAdd`，桌面端取消 Prefill 每 4 层强制 `flush_cmd()`。
  - `v3` 专属辅助算子（`llm_deltanet_recur_v3_nv.comp` 合并状态写回砍半写流量 + Warp 归约、`llm_gqa_attn_v3_nv.comp` 32 线程单 Warp 内循环零屏障、`llm_rmsnorm_v3_nv.comp` 与 `llm_qk_rope_v3_nv.comp` Warp 归约），不影响 `v2` 路径。
- **可选详细性能分析（默认关闭）**：
  - 原生执行器内置 Vulkan Timestamp Query（`VkQueryPool`）与 CPU 侧分阶段计时，默认关闭零开销；开启后统计设备型号、驱动版本、Vulkan 版本、实际/请求内核、回退原因、Subgroup 大小、显存堆与占用、模型加载耗时、输入/输出 Token 数、Prefill/Decode 耗时与速度、首 Token 延迟（TTFT）、每 Token 平均耗时、GPU 实际计算耗时（按模块细分）、Queue Submit 耗时、Fence 等待耗时、GPU 回读耗时与 CPU 采样耗时，严格区分等待、计算与传输耗时。

## Android 模型按文件 SHA-256 增量复用（2026-12-06）

- `src/apps/android-display/app/src/main/java/com/aasc/display/RemoteModelManager.kt` 在 `ensureModel` 准备 `staging` 目录时新增 `tryReuseExistingFile`：对 `directory`（如 `active/`）中已存在且大小与 SHA-256 与远端清单完全一致的文件，跳过网络下载，优先使用 `Files.createLink` 创建同文件系统硬链接（零额外存储占用、毫秒级完成、不破坏旧目录 inode 以确保 `replaceDirectory`/`rollbackInstall`/`finalizeInstall` 原子回滚安全），底层文件系统不支持硬链接时自动降级为 `copyTo`。
- 修改 `config.json` / `llm_config.json` 等小配置文件时，仅增量下载变更文件，不再触发 500 MB+ 大权重整包重下与持续 `llm.status` 进度回传；同时覆盖 LLM、ASR、声纹、YOLO 等所有走 `RemoteModelManager` 的模型。

## 修复长批推理队列误判超时与 Android 思考过滤心跳（2026-12-06）

- 针对长时间并发批处理（如 `xargs`）或老手机 CPU 大图思考期间偶发 `LLM_REQUEST_TIMEOUT` 的问题：
  - `src/apps/server/modules/llm/llm-gateway-service.js`：将默认空闲超时 `requestTimeoutMs` 由 `120000`（2 分钟）放宽至 `300000`（5 分钟），并新增 `renewDevicePendingTimeouts(displayId)`，在收到某设备的 `llm.chunk` 或 `llm.completed` 时一并为该设备排队中的其他在途请求续期（设备真正卡死无输出时仍按时触发 `LLM_REQUEST_TIMEOUT` 并下发 `llm.cancel`）。
  - `src/apps/android-display/app/src/main/java/com/aasc/display/MnnLlmModelManager.kt`：在关闭思考（`ThinkOutputFilter` 过滤 `<think>` 内容）导致输出为空期间，每 5 秒发送一次空心跳 `onChunk("")` 给网关续期，防止长思考阶段被误判为空闲超时。

## 抑制递增计数复读循环：presence/frequency penalty 与循环熔断（2026-12-05）

- 针对 0.8B 推理模型在视觉不确定场景出现递增计数型复读循环（如列表模板重复、仅序号递增）的问题：
  - 默认模型 `res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn/config.json` 新增 `presence_penalty: 1.0`、`frequency_penalty: 0.15`、`penalty_window: 256`（保留 `penalty: 1.1`、`temperature: 0.6`、`topP: 0.95`、`topK: 20`），Android 端 MNN 原生 `Sampler::stepPenalty` 直接读取生效，无需重编 APK；同步更新 `.manifest.json`、三份模型清单摘要（`totalBytes: 551174271`）及对应单测断言。
  - PC 端 `src/native/gpu-inference/llm-worker.cpp` 同步将采样器由二值 `unordered_set` 升级为频次统计 `unordered_map<int, int>`，对齐执行 `repetition_penalty + presence_penalty + frequency_penalty`（窗口 256），并新增轻量 4-gram 高频复读熔断（最近 160 token 内同一 4-gram 连续命中 ≥ 6 次时，思考阶段自动注入 `</think>\n\n` 收束并继续给出结论，正文阶段直接干净停止）。

## PC GPU 正式集成自研 Vulkan ViT 与 Android 端大图降采样（2026-12-05）

- 正式桌面多模态视觉编码器（`src/native/gpu-inference/vision-encoder.h/.cpp`）由官方 MNN Vulkan 切换为自研 Vulkan Compute ViT（`3rd/mnn-llm-test/vk_llm/qwen35_vit_loader.h/.cpp` + `qwen35_vit_vk.h/.cpp` + 6 个 `vit_*.comp` 着色器，经 `scripts/ops/prepare-gpu-inference.js` 统一编译校验）：
  - 原图经 `readImage` 解码（PNG/JPEG/WebP）后按 NHWC 打包为线性 RGBA8，**不做 CPU 缩放**，直接由 `vit_resize_patchify.comp` 在 GPU 上完成双线性缩放、归一化与 2×2 merge patch 重排，随后串联 32×32 共享内存分块 INT4 GEMM、2D RoPE 与零屏障 SIMD8 FlashAttention 完成 12 层 ViT + PatchMerger。
  - `Qwen35VitVkRuntime` 跳过软件 Vulkan（`VK_PHYSICAL_DEVICE_TYPE_CPU`），`buf_rgba_` 初始 16 MB（`2048×2048`）并在遇到超高分辨率原图时按需扩容至最高 32 MP。
  - 保留 `positions_`（CPU MNN mRoPE 轻量位置子图）与 `aasc-vision-verify` 的 MNN CPU 对照路径；Intel HD Graphics 610 实测 `416×416` `cosine = 0.99979`、`600×400` `cosine = 0.99994`，`aasc-llm-worker` 真实多模态推理 `visionMs = 3,142 ms`（较官方 MNN Vulkan 9.71s 提速 ~3×）。
- Android 端 `VisionImageCodec.kt` 新增 `decodeDownsampled(maxTargetPixels = 1024*1024, maxBodyBytes = 25MB, maxSourcePixels = 32MP)`：先以 `inSampleSize` 硬件降采样解码，再校正 EXIF 方向并等比缩放到总像素 ≤ `1024×1024`；`MnnLlmModelManager.kt` 的 `LlmImageFileStore` 改为调用 `decodeDownsampled` 并写出压缩 JPEG（quality 90）供 MNN imgcodecs 读取，避免 12MP/48MP 原图在移动端 OOM 与数秒级无损 PNG 写盘。

## 放宽 LLM 网关单图大小上限（2026-12-05）

- 针对高分辨率手机照片/截图触发 `HTTP 400 / LLM_IMAGE_INVALID (LLM 图片数据超过大小限制)` 的问题，保持零 JPEG 重编码透传（由下游 ViT 推理前直接缩放至目标网格），放宽网关与桌面执行器单图大小限制：
  - `src/apps/server/boot/server-app.js`：`express.json` 请求体上限由 `50mb` 放宽至 `100mb`（覆盖单次最多 4 张大图 + Base64 膨胀）。
  - `src/apps/server/modules/llm/llm-gateway-service.js`：`LLM_IMAGE_MAX_BYTES` 由 `6 MB` 放宽至 `25 MB`，`LLM_IMAGE_MAX_DATA_URL_LENGTH` 由 `8 MB` 放宽至 `35 MB`。
  - `src/apps/server/modules/llm/desktop-llm-executor.js`：单张解码后图片字节数上限同步放宽至 `25 MB`。
- 同时在独立测试目录 `3rd/mnn-llm-test/vk_llm/` 完成 Qwen3.5 视觉编码器（`visual.mnn`）自研 Vulkan Compute 原型（含 ViT 前 GPU 双线性缩放 + patchify、32×32 共享内存分块 INT4 GEMM、零屏障单 Subgroup FlashAttention）的精度对齐与测速验证，见 `3rd/mnn-llm-test/vk_llm/BENCHMARK.md`（本轮尚未替换正式 `vision-encoder.cpp`）。

## PC GPU 轻量采样器防复读与 `</think>` 修复（2026-12-05）

- `Qwen35VkRuntime` 暴露只读 `logits_ptr()`（直接映射 host-visible `buf_logits_`，零拷贝），`src/native/gpu-inference/llm-worker.cpp` 读取模型 `config.json` 的 `penalty`（默认 `1.1`）、`temperature`（沿用模型配置）、`topK`（`20`）、`topP`（`0.95`），在每次 decode 时对最近 128 个已生成 token 施加 repetition penalty 并执行 Top-K + Temperature + Top-P 采样，解决 Qwen3.5-0.8B 思考模式在纯 greedy argmax 下易陷入复读死循环的问题。
- 由于 MNN 3.6.1 的 `PipelineTokenizer`（`tokenizer.mtok`）未将 `added_tokens` 中的 `</think>`（token `248069`）纳入 `BPEModel::id_to_token_`，导致 `decode(248069)` 返回空串，现将默认模型 `config.json` 的 `tokenizer_file` 切回 `"tokenizer.txt"`，并将 `llm-worker.cpp` 的 `resolveTokenizerPath` 默认回退顺序调整为优先 `tokenizer.txt` → 再回退 `tokenizer.mtok`，同时确保 PC GPU 与 Android 端思考模式完整输出 `</think>`。
- 默认模型 `llm_config.json` 的 `jinja.chat_template` 末尾改为按 `enable_thinking` 条件分支（关闭时注入 `<think>\n\n</think>\n\n`，开启时注入 `<think>\n`）；Android 端 `aasc_mnn_jni.cpp` 在开启思考且首个输出不以 `<think>` 开头时与 PC GPU 一致补发 `<think>\n`，确保两端输出格式统一。详见 `docs/task/2026-12-05_PC_GPU采样器防复读与think标签修复.md`。

## PC GPU 动态 KV Cache 扩容与 token 上限对齐 Android（2026-12-05）

- 桌面 GPU 执行器（`desktop-llm-executor.js`、`llm-worker.cpp`）与 Android 端（`MnnLlmModelManager.kt`）的单次输出 `max_tokens` / `max_completion_tokens` / `max_output_tokens` 默认值统一为 `4096`，允许范围 `1 ~ 131,072`；桌面单条文本长度上限放宽至 `1,048,576` 字符。
- `Qwen35VkRuntime`（`3rd/mnn-llm-test/vk_llm/qwen35_vk.h/.cpp`）改为**按需动态扩容 KV Cache**：
  - 初始仍按 `4096` tokens 分配（仅占 96 MB），短对话或客户端传入大 `max_tokens` 时不预分配超大显存。
  - Prefill 前与 Decode 步进触及容量边界时调用 `ensure_kv_capacity(needed_seq, valid_seq_to_preserve)`：按 2 倍增长（上限 `262,144` 并受设备 `maxStorageBufferRange` 约束），必要时通过 `vkCmdCopyBuffer` 按 6 层无损迁移旧 KV 并原地更新 `ds_qk_` / `ds_gqa_` 描述符集；分配失败时保留原可用状态并明确报错。
  - 下次请求 `reset_state()` 时，若此前扩容超过 `8192`，自动回缩到 `4096`，避免超长上下文后长期占用宿主机内存。详见 `docs/task/2026-12-05_PC_GPU动态KV扩容与token上限对齐Android.md`。

## PC GPU 兼容 MNN 3.6.1 新图结构与 FP16/FP32 Scale（2026-12-05）

- `Qwen35Model`（`3rd/mnn-llm-test/vk_llm/qwen35_loader.h/.cpp`）在保持对既有旧版 MNN Qwen3.5 导出图（合并 `q_proj 1024→4096` + 独立 `q_norm`/`k_norm` `LayerNorm` + FP32 scale）完全兼容的基础上，新增兼容 MNN 3.6.1（`d407447`）新图格式：
  - 解析 `type == "RoPE"`（`/layers.%d/self_attn/FusedRoPE`）内联的 `q_norm.gamma` 与 `k_norm.gamma`（256 维），并在加载末尾显式校验全部 6 个 Full Attention 层的 `q_norm`/`k_norm` 齐全，避免静默缺失导致乱码输出。
  - 解析拆分后的 `q_proj`（2048）与 `q_gate_proj`（2048），在 `load()` 阶段按 8 heads × `[256 Q 行, 256 Gate 行]` 无损交错拼接进模型内部缓冲，使对外呈现仍为标准 `1024→4096` 布局；Vulkan shader、推理算子与 GPU dispatch 次数均保持不变。
  - `Q4Linear` 统一封装权重与 `alpha`（`zero + scale`）读取接口，同时支持 FP32 scale（8 字节/block）与 FP16 scale（4 字节/block，对应 `scaleStorage: "FP16"`），供 Vulkan、CPU、GLES 三端复用。
- `src/native/gpu-inference/llm-worker.cpp` 加载分词器时优先读取 `config.json` 中声明的 `tokenizer_file`，缺失或不存在时依次回退 `tokenizer.mtok` → `tokenizer.txt`，兼容 MNN 3.6.1 默认 `.mtok` 与旧版 `.txt` 模型目录。详见 `docs/task/2026-12-05_PC_GPU兼容MNN361新图与FP16_Scale.md`。
- 同日已将默认模型目录 `res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn/` 原地替换为新导出的 Qwen3.5-0.8B Heretic MNN 3.6.1（FP32 scale，保留原 `modelId`，`revision: heretic-20261205-fp32-mnn361`，共 10 文件 / 551,174,015 字节，含 `tokenizer.mtok` 与 `tokenizer.txt`），原目录备份为 `.bak-20261205`，并同步更新三份模型清单摘要。

## LLM 网关按模型名指定设备与 `server-gpu` 命名统一（2026-12-05）

- 服务端本机 GPU 执行器 ID（LLM 与 ASR/声纹日志来源）统一由 `@server-gpu` 改为 `server-gpu`。
- OpenAI 兼容网关支持在模型 ID、别名或默认映射名末尾追加 `(@设备名)`（如 `qwen3.5-0.8b-claude-opus-distilled-mnn(@server-gpu)`、`qwen3.5-0.8b-claude-opus-distilled-mnn(@display-xxx)`）指定目标推理设备，优先级高于 `X-AASC-Display-Id` 请求头；未带后缀时维持原有自动路由（优先 `server-gpu`）。
- 下发给目标执行器的 `llm.request` 剥离后缀并传递规范 `modelId`；OpenAI 响应 `model` 保留客户端请求的原值；目标不可用/未加载模型/队列满时直接报错，不静默切设备。
- `GET /v1/models` 在原有基础模型项（自动路由）之后，为每个当前就绪设备追加 `<modelId>(@<displayId>)` 条目；Android 子服务器复用同一套网关代码，因不启用桌面 GPU 执行器，仅列出自身已就绪显示端。

## Intel 桌面 v2 推理内核（2026-12-04）

2026-12-04：已从本轮历史会话记录中完整恢复原始 v2 着色器（`llm_q4_gemv_v2.comp` 四行 `uint32` + `subgroupAdd`、`llm_q4_gemm_v2.comp` 8-token + `subgroupAdd`，`local_size_x=32`），并在 `Qwen35VkRuntime` 中按设备能力自动选核：Intel 设备（`vendorID == 0x8086`）且支持 Compute Subgroup Basic/Arithmetic 且 `subgroupSize >= 8` 时启用 `v2-intel-subgroup`，其他 GPU、能力不足、管线创建失败或显式设置 `AASC_LLM_KERNEL=v3` 时自动回退 `v3-uvec4`；原图处理、视觉特征及三轴 mRoPE 逻辑保持不变，并通过 `llm-worker` 的 `ready` 与 `metrics.kernel` 报告实际生效内核。详见 `docs/task/2026-12-04_Intel桌面LLM的v2内核.md`。

## 原图处理修复（2026-12-04）

参考 llama.cpp 的 Qwen 视觉网格与 mRoPE 处理，桌面 GPU 按原图比例选择 32 像素对齐的矩形网格，每图最多 169 个视觉 token；极端比例还受网格单边上限约束。图文生成分别追踪 KV 缓存位置与多模态旋转位置。保留现有 MNN 视觉模型、GPU 和网关协议；WebP 原图按内容使用系统 libwebp.so.7 解码，不使用 OCR。模型矩形网格及 GPU/CPU 数值已验证；实际 Page Assist 客户端仍待验收。详见 `docs/task/2026-12-04_Qwen原图多模态处理.md`。

## 需求与范围

2026-12-03：桌面正式GPU及DeX真机验收完成（服务5/5、设备11/11、JVM5/5）。签名Offline产物仍待出包机生成。

用户已确认桌面图像、移动GPU语音、防卡顿开关、移动LLM CPU与真机测试。首轮桌面目标为当前Linux x64，其他桌面系统尚未验收。移动服务端指Android APK内置Node及其原生执行层，沿用现有AASC显示端桥接。

| 模块 | 当前实现 | 默认 |
| --- | --- | --- |
| 桌面ASR | 自研SenseVoice Vulkan Compute，原CPU执行入口退出正式链路 | GPU FP32 |
| 桌面声纹 | ERes2Net-base GPU提取，保留512维历史库、阈值和门控 | Vulkan Compute FP32 |
| 桌面Qwen3.5 | 自研Vulkan语言内核、官方MNN Vulkan视觉模块、现有Chat/Responses网关 | GPU文本及图片 |
| 移动ASR/声纹 | 原生GPU，分别选择OpenGL或Vulkan graphics MRT4-FP16 | OpenGL MRT4-FP16、防卡顿关闭 |
| 移动LLM | 官方MNN CPU文本及图片，保留核数和亲和性 | 既有CPU策略 |

音频解析、Fbank、CTC、分词、图片预处理与位置坐标属于宿主处理。声纹小型seg1 GEMM尾部沿用原实现；多人分割使用ORT segmentation，embedding统一GPU，不再隐藏加载第二套CPU声纹模型。宿主平均连接聚类保留已知人数固定簇数及AUTO相似度阈值语义。独立3rd对照测试仍可保留CPU参考。

## 图像与历史测速的关系

原自研qwengpu CLI只接收文本token，缺少视觉执行、特征注入及多模态位置编码，因此原测速只有文本。模型本身包含visual.mnn，独立APK原来经官方MNN CPU支持图片；GPU并非只能处理文字。

正式语言模型采用已验证的自研Qwen35VkRuntime；完整官方MNN Vulkan语言路径在本机出现异常输出，未采用。视觉模块固定MNN revision d407447ed56c4121a11ccbd266dc184ca1ead0c2，使用Vulkan buffer后端。原融合无缓存Attention在本机产生错误视觉向量，现仅在内存将其拆为等价MatMul/Softmax等GPU算子，不修改原模型或权重摘要。重型算子若落到CPU则报错。声纹Vulkan MRT4在Adreno540上对conv3x3片元shader单独使用glslang -Os简化控制流，其余shader保留既有编译方式；仍为mediump和四路FP16颜色附件。

图片按宽高比缩放至32像素对齐的动态网格，最多169个视觉token；正方图维持416×416。复用官方Tokenizer/Jinja模板。固定模型只有image_embeds输出和四个语言输入，无deepstack；不能依据陈旧has_deepstack配置强行注入。mRoPE角度由原模型轻量位置子图产生，不执行CPU语言模型。语言内核支持4096上下文、128-token分块prefill与图文embedding输入。

历史835文本测速CPU约10—11tok/s、自研Vulkan约6.61tok/s，支持用户保留移动CPU选择；这些旧数字不能替代本轮图像端到端验证。桌面与真机的新结果见任务文档，所有短样本均不作为长期性能或准确率承诺。

## 配置与生命周期

2026-12-04：服务器本机LLM新增运行时开关，llm.desktopGpuEnabled默认false；启用后仍使用本节GPU图文执行器，关闭即撤销本机路由并释放进程，网关和其他设备保留独立生命周期。配置及验收见[LLM开关与媒体搜索设计](server-llm-media-search.md)。

移动语音权威配置现按设备稳定displayId保存{enabled,asr,voiceprint}，两项推理分别保存{backend,smooth}。backend仅允许opengl-mrt4-fp16与vulkan-mrt4-fp16，缺省OpenGL、防卡顿false。控制端在设备能力设置中发送带type、displayId的setGpuInferenceConfig，服务端复用设备状态保存流程，经config.set持久化后广播全部控制端并只下发目标设备；重连补发该设备快照，不增加HTTP配置接口。历史全局配置仅用于首次迁移。设备级后续实现及验收见[设备级语音设计](device-speech-inference.md)。

APK串行应用配置，引擎锁覆盖推理、换代与释放；新引擎创建成功后替换，失败保留旧引擎并报告错误。状态展示实际backend、ready、device、smooth及实际小块调度；旧APK缺桥明确提示更新。GPU失败报告能力不可用，不回退CPU。开启防卡顿时请求低优上下文/队列并缩小提交批次，无法保证所有驱动提供硬件低优。

设备关闭或尚未收到权威配置时不自动下载、加载语音模型；关闭后在途推理结束再释放引擎，下载和模型准备通过启用代次过滤迟到回调。关闭推理保留录音/上传能力及磁盘缓存。POST /api/asr/recognize统一选择已启用且就绪的桌面或设备执行器，server/display为优先类别，首选不可用时可用另一类别；请求来源与执行器分别保存。

ASR与声纹各自拥有EGLContext/Surface，不能终止WebView和其他引擎共享的EGLDisplay；每次调用恢复原线程EGL状态。DeX验收固定当前显示屏，同签名debug测试入口在主应用进程执行，release不包含该入口。

桌面常驻worker由Node客户端维护有限队列、请求ID、真实ready、超时与退出清理。llm-server任务引用计数控制本机节点生命周期；本机GPU就绪时默认优先，显式Android目标保持原路由。取消终止活动worker后有界重建，后续请求正常准入，不重放旧生成。停止最后任务、SIGTERM及服务退出清理进程。

## 构建与文件

- src/native/gpu-inference：正式音频/LLM worker、Android JNI、Vulkan声纹MRT4、视觉编码及Attention拆解。
- src/external/gpu、src/external/asr、服务器voiceprint/llm/config模块：运行清单校验、业务适配及既有网关联动。
- Android GpuAudioNative/GpuAudioOptions、AsrEngine、VoiceprintEngine、NativeBridge：原生GPU及权威配置桥；旧CPU策略仅保留协议读取兼容。
- gpu-inference-settings.js及display.html：两项独立后端/防卡顿设置、配置应用和实际状态。
- prepare-gpu-inference.js及npm自测脚本：由受控源码生成着色器，编译、原子暂存平台程序和MNN库，最后写尺寸/SHA256清单。生产启动不依赖3rd/build目录；代码根与稳定模型数据根分离。

生产包从src收集平台运行资源，缺资源/校验失败则相应能力不可用。二进制、模型、日志、APK不提交Git。移除根sherpa-onnx-node依赖；独立Node显示端自己的依赖不随此次改动删除。

Offline servicePackage、minApk、dependenciesPackage待出包标记为true，taskCode及独立显示端包保持原值。普通withserver APK用于当前真机验收；签名Offline产物由持有密钥的出包机另行构建，当前不宣称已发布。

## 验收与风险

单元验证请求隔离、队列、取消/重建、配置校验、权威广播与清单损坏；真实桌面验证三种音频GPU后端、历史声纹数值、文本/红蓝图片、正式Chat/Responses、流式和取消后恢复。真机覆盖两种MRT4及防卡顿组合、CPU参考声纹兼容、双OpenGL共存/换代、临时库匹配、多人分段与CPU图文LLM。测试不写持久化声纹库。

主要限制为固定模型与Linux桌面目标、旧Adreno驱动兼容性及设备内存。硬件/模型不可用不启动CPU兜底，不影响媒体等无关能力。验收结果和APK摘要在对应task记录。

需求分析曾按analyze-requirement-level的enterprise模式记录为L6模块契约、L7集成联动；现已按上述数据流拆解并获得用户确认，不再保留已被图像要求替代的仅文本建议。

## Windows x64 本地 LLM（2027-01-01）

控制端沿用服务器本地 LLM 开关。Linux 和 Windows x64 可用，Android 内嵌服务保持原策略。Windows 只构建 Qwen 图文执行器，静态编入固定版本 MNN 的分词器，使用系统 WIC 解码图片、从模型读取旋转位置参数。Vulkan 文本和视觉路径优先选择支持计算的 NVIDIA，再选择其他独显、核显；不使用软件设备。显示实际设备、设备本地堆容量和后端，分开报告平台、运行资源及加载错误。保留网关按需加载和关闭释放机制。

## 桌面模型自动准备（2027-01-01）

Windows 和 Linux x64 通过本机 LLM 开关决定是否准备模型。开关开启或带着开启配置重启时，后台检查固定 Qwen 图文模型。Node min 没有本地 manifest.json 时复用代码包里的模型定义，通过 HTTPS 从 aimodel/llm 下的模型 ID 和版本目录获取项目实际导出的文件。摘要以签名代码包内定义为准。每个文件独立校验和复用，失败可重试，关闭取消传输。仅网关有使用者时加载 GPU，设备路由和原有远端开关保持不变。
