# 正式服务端 GPU 推理接入伪代码（桌面与移动）

## NVIDIA v3-nvidia-warp 内核、显存分层、GPU Top-K 与性能分析（2027-01-02）

```text
移除旧版 v3-uvec4
  → 删除 3rd/mnn-llm-test/vk_llm/shaders/llm_q4_gemv.comp、llm_q4_gemm.comp
  → 从 prepare-gpu-inference.js、build_linux.sh、qwen35_vk.cpp 移除 spv_llm_q4_gemv / spv_llm_q4_gemm 与 "v3-uvec4"
  → 保留 llm_q4_gemv_v2.comp / llm_q4_gemm_v2.comp（v2-intel-subgroup）

新增着色器（glslangValidator --target-env vulkan1.1 + spirv-val）
  → llm_q4_gemv_v3_nv.comp       (128 线程 = 4 Warps/WG，Shared Memory 缓存 X，每 Group-64 单次 Wzs 解包，subgroupAdd)
  → llm_q4_gemm_v3_nv.comp       (4 Warps/WG，Shared Memory 分块复用 X，subgroupAdd)
  → llm_deltanet_recur_v3_nv.comp(Pass1 只读 S 不写回，Pass2 融合 decay 单次写回 S，4-Warp subgroupAdd)
  → llm_gqa_attn_v3_nv.comp      (32 线程单 Warp，每线程 2×vec4，内循环 0 barrier 纯 subgroupAdd)
  → llm_rmsnorm_v3_nv.comp       (Warp subgroupAdd 归约)
  → llm_qk_rope_v3_nv.comp       (Warp subgroupAdd 归约)
  → llm_logit_penalty.comp       (1 WG 原地对最多 256 个历史 token 施加 repetition/presence/frequency penalty)
  → llm_topk.comp                (两阶段并行 Top-K，K<=128，每 token 仅回读 <=1 KiB)

Qwen35VkRuntime::init(model, max_seq, max_prefill, force_kernel, enable_profile)
  → 读取设备 VkPhysicalDeviceProperties2 + VkPhysicalDeviceSubgroupProperties + VkPhysicalDeviceMemoryProperties
  → 记录 device_name, driver_version, vulkan_version, subgroup_size, memory_heaps, timestamp_period, supports_timestamp
  → 确定 requested_kernel = force_kernel 或 AASC_LLM_KERNEL 或 "auto"（规范化为 auto|v2|v3，非法值明确报错）
  → 能力检测：
      has_subgroup_v2 = (Compute BASIC|ARITHMETIC) && subgroupSize >= 8
      has_warp_v3     = (Compute BASIC|ARITHMETIC) && subgroupSize == 32
  → 选核策略：
      requested == "v3":
        → 若 !has_warp_v3 → 写入 last_error 并返回 false（不静默回退）
        → 尝试创建 v3-nvidia-warp 管线；失败则写入 last_error 并返回 false
      requested == "v2":
        → 若 !has_subgroup_v2 → 写入 last_error 并返回 false
        → 创建 v2-intel-subgroup 管线；失败返回 false
      requested == "auto":
        → 若 vendorID == 0x10de (NVIDIA) 且 has_warp_v3：
            尝试创建 v3-nvidia-warp；成功 → kernel="v3-nvidia-warp"
            失败 → 记录 fallback_reason 并尝试 v2-intel-subgroup
        → 否则（Intel 或其他 GPU / NVIDIA 不满足 v3）：
            若 vendorID == 0x10de 记录 fallback_reason；尝试 v2-intel-subgroup
        → 若 v2 也不支持或失败 → 写入 last_error 返回 false（不回退旧 v3-uvec4，不回退 CPU）

显存分层与采样数据流
  → buf_logits_ = DEVICE_LOCAL（严禁 HOST_VISIBLE / BAR1）
  → 上传缓冲 buf_x_host_ / buf_angles_ / buf_deepstack_ / buf_penalty_in_ = HOST_VISIBLE | HOST_COHERENT
  → 回读缓冲 buf_topk_out_ / buf_pidx_ / buf_pval_ = HOST_VISIBLE | HOST_COHERENT（优先 HOST_CACHED）
  → forward_sample(token_ids, start_pos, penalty_entries, penalty_cfg, top_k, out_candidates, out_logits):
      → 若 L > 1 且非移动旧驱动：单次 CommandBuffer 执行完整 24 层 Prefill（移除每 4 层强制 flush）
      → lm_head GEMV → buf_logits_ (DEVICE_LOCAL)
      → 若 penalty_entries 非空：dispatch llm_logit_penalty 原地调整 buf_logits_[id]
      → 两阶段 dispatch llm_topk(N=248320, K=clamp(top_k,1,128)) → buf_topk_out_ (<=1 KiB)
      → 若 out_logits 非空（验证模式）：vkCmdCopyBuffer(buf_logits_ → HOST_CACHED staging)
      → 提交并等待 fence，回读 Top-K 候选到 CPU 执行 Temperature + Top-P + RNG(seed)

性能分析（enable_profile=true 时生效，默认 false 零开销）
  → 创建 VkQueryPool(VK_QUERY_TYPE_TIMESTAMP)，在每个阶段起止写 vkCmdWriteTimestamp
  → 单次 forward 结束后通过 vkGetQueryPoolResults 读取时间戳并按 timestampPeriod(ns) 换算 ms
  → 汇总输出：
      deviceInfo { device, driverVersion, vulkanVersion, requestedKernel, kernel, fallbackReason, subgroupSize, localMemoryMiB, memoryTypesSummary, allocatedDeviceBytes }
      stepProfile { queueSubmitMs, fenceWaitMs, gpuComputeMs, readbackMs, cpuSampleMs, modules: { rmsnormMs, gemvMs, gemmMs, convMs, recurMs, qkRopeMs, gqaMs, swigluMs, lmHeadMs, sampleGpuMs } }

llm-worker.cpp 协议扩展
  → init 消息支持可选字段：kernel("auto"|"v2"|"v3")、profileEnabled(bool)
  → ready 事件透出：device, localMemoryMiB, backend, kernel, requestedKernel, fallbackReason, driverVersion, vulkanVersion, subgroupSize, memorySummary, modelLoadMs, allocatedDeviceMiB, profileEnabled
  → 单次推理请求支持可选字段：seed(uint32)、topK(int)、profile(bool)、disableLoopBreak(bool)
  → result.metrics 透出：kernel, requestedKernel, fallbackReason, ttftMs, prefillMs, decodeMs, avgTokenMs, profile(开启时返回完整细项)
```

## Android 模型增量复用（按文件 SHA-256 硬链接复用未变更权重，2026-12-06）

```text
RemoteModelManager.ensureModel(...) (RemoteModelManager.kt)
  → 准备同级 stagingDirectory (.active.staging)
  → 遍历 model.files:
      → existing = File(directory, modelFile.name)
      → 若 tryReuseExistingFile(existing, destination, modelFile) 返回 true：
          → 校验 existing.isFile && existing.length() == modelFile.size && ModelHash.matches(existing, modelFile.sha256)
          → 优先 Files.createLink(destination.toPath(), existing.toPath())（零额外空间、毫秒级、保留原目录 inode 供原子回滚）
          → 若文件系统不支持硬链接：降级 existing.copyTo(destination, overwrite = true)
          → 跳过网络下载，不触发冗余进度回调
      → 否则：仅增量下载变更文件 ModelDownloader.download(...)
  → 校验 stagingDirectory 完整后原子 replaceDirectory；加载失败时 rollbackInstall 仍可无损恢复旧目录
```

## 修复长批推理队列误判超时与 Android 思考过滤心跳（2026-12-06）

```text
LlmGatewayService (src/apps/server/modules/llm/llm-gateway-service.js)
  → 默认空闲超时 requestTimeoutMs = 300000（5 分钟）
  → renewDevicePendingTimeouts(displayId):
      → 遍历 this.pending 中 targetDisplayId === displayId 的全部在途/排队请求，逐一续期 scheduleRequestTimeout
  → handleDisplayMessage(displayId, data):
      → 收到 llm.chunk 时：调用 renewDevicePendingTimeouts(displayId)，前序任务正常推进时同设备排队请求不被误杀；设备真正静默后仍按时超时取消
      → 收到 llm.completed 时：先 finish 当前请求，再调用 renewDevicePendingTimeouts(displayId) 给下一个刚出队的请求完整空闲窗口

Android MnnLlmModelManager.kt
  → generate 回调中若 thinkingFilter 正在过滤 <think> 导致 output 为空，且距上次发送 chunk >= 5000 ms：
      → 回调 onChunk("") 发送空心跳，网关仅续期不向客户端输出文本
```

## 抑制递增计数复读循环：presence/frequency penalty 与循环熔断（2026-12-05）

```text
默认模型 config.json（Android MNN 与 PC GPU 共用）
  → penalty = 1.1
  → presence_penalty = 1.0
  → frequency_penalty = 0.15
  → penalty_window = 256
  → 同步更新 .manifest.json 与三份模型清单摘要

llm-worker.cpp :: SamplerConfig & sampleNextToken
  → SamplerConfig { penalty=1.1, presencePenalty=1.0, frequencyPenalty=0.15, temperature=0.6, topK=20, topP=0.95, penaltyWindow=256 }
  → loadSamplerConfig(configPath): 依次读取 penalty/repetition_penalty、presence_penalty、frequency_penalty、penalty_window、temperature、topK、topP
  → sampleNextToken(logits, vocabSize, history, cfg, rng):
      → 统计 history 末尾 penaltyWindow 个 token 的频次 counts[id]
      → 遍历 vocab：若 count > 0：
          → 若 penalty > 1.0: score = score > 0 ? score / penalty : score * penalty
          → score -= presencePenalty + frequencyPenalty * count
      → Top-K + Temperature + Top-P 采样

llm-worker.cpp :: detectRepetitionLoop(generatedIds)
  → 在最近 160 个已生成 token 中检测连续高频 4-gram 重复（允许中间夹杂递增数字等短差异）
  → 若同一 4-gram 在最近 160 token 内出现 >= 6 次且末尾刚再次命中：
      → 若仍处于 <think> 内且未输出 </think>：向 KV 注入 </think>\n\n（248069 + 换行）强制收束思考并继续生成最终回答（单次请求最多触发一次）
      → 若已在正文内：直接干净终止生成
```

## PC GPU 集成自研 Vulkan ViT 与 Android 端大图降采样（2026-12-05）

```text
prepare-gpu-inference.js :: generateShaders()
  → 新增 vit_shaders_spv 组：编译并 spirv-val 校验 6 个 vit_*.comp 着色器生成 vit_shaders_spv.h

Qwen35VitVkRuntime (3rd/mnn-llm-test/vk_llm/qwen35_vit_vk.h/.cpp)
  → init(): 跳过 VK_PHYSICAL_DEVICE_TYPE_CPU 软件设备，优先独立/集成硬件 GPU；
            buf_rgba_ 初始按 2048x2048 (16 MB) 分配
  → encode_rgba(rgba, src_w, src_h, grid_w, grid_h, out):
      → 若 src_w * src_h > max_src_pixels_ 且 <= 32,000,000：
          按需重建扩容 buf_rgba_ 并原地更新 ds_resize_ 描述符
      → 单次 CommandBuffer 串联：
          vit_resize_patchify (GPU 双线性缩放 + 归一化 + 2x2 patchify)
          → patch_embed (32x32 共享内存分块 Q4 GEMM)
          → vit_pos_embed
          → 12 × ViT Block (LayerNorm → Q/K/V → 2D RoPE → 零屏障 SIMD8 FlashAttention → O_proj+res → LayerNorm → fc1+GELU → fc2+res)
          → PatchMerger (LayerNorm → fc1+GELU_exact → fc2 → [merged, 1024])

VisionEncoder (src/native/gpu-inference/vision-encoder.h/.cpp)
  → load(directory, reference=false):
      → 正式 GPU 路径加载 Qwen35VitModel + Qwen35VitVkRuntime（不再创建 MNN Vulkan 视觉 RuntimeManager）
      → 保留 positions_（CPU MNN 轻量 mRoPE 子图）与 AASC_GPU_TEST_REFERENCE 的 MNN CPU 对照路径
  → encode(file):
      → readImage(file) 解码原图（PNG/JPEG/WebP）→ cvtColor(BGR2RGBA)
      → chooseVisionGrid(w, h) 计算目标网格（32px 对齐，最多 169 tokens）
      → vitVk_.encode_rgba(rgba, w, h, gridW, gridH, embedding)，校验维度与有限数值

Android LlmImageFileStore.materialize(dataUrl) (MnnLlmModelManager.kt)
  → 解析 data URL Base64 字节
  → BitmapFactory.Options(inJustDecodeBounds=true) 读取原图宽高
  → 若 W * H > 1024 * 1024：
      → 计算 2 的幂次 inSampleSize 硬件降采样解码，再等比 createScaledBitmap 至总像素 <= 1024 * 1024（宽高对齐 >= 1）
  → 输出压缩 JPEG (quality=90) 临时文件供 MNN imgcodecs 读取，及时 recycle 中间 Bitmap
```

## 放宽 LLM 网关单图大小上限（2026-12-05）

```text
server-app.js
  → express.json({ limit: '100mb' })  // 支持单次最多 4 张大图 + Base64 膨胀

llm-gateway-service.js
  → LLM_IMAGE_MAX_BYTES = 25 * 1024 * 1024           // 单张原始图片 <= 25 MB
  → LLM_IMAGE_MAX_DATA_URL_LENGTH = 35 * 1024 * 1024 // Base64 data URL <= 35 MB
  → 零重编码透传原图，由下游 ViT 推理前直接缩放至目标网格

desktop-llm-executor.js
  → 单张解码后图片字节数校验放宽至 <= 25 * 1024 * 1024
```

## PC GPU 轻量采样器防复读与 `</think>` 修复（2026-12-05）

```text
SamplerConfig { penalty=1.1, temperature=1.0, topK=20, topP=0.95, penaltyWindow=128 }
  → 初始化时从 config.json 读取 penalty/repetition_penalty、temperature、topK/top_k、topP/top_p
  → 单次请求可传 temperature / topP 覆盖

sampleNextToken(logits[248320], history, cfg, rng)
  → 收集 history 末尾 penaltyWindow 个已生成 token 集合 seen
  → 单趟扫描 vocabSize(248320)：
      → 若 id 在 seen 且 cfg.penalty > 1.0：
          score = score > 0 ? (score / cfg.penalty) : (score * cfg.penalty)
      → 维护大小为 topK 的最大候选列表 top[topK]
  → 若 cfg.temperature <= 1e-5 或 topK <= 1：返回 top[0].id
  → 对 top 按 score 降序排列，计算 softmax((score - max) / temperature)
  → 按累加概率截断至 topP（至少保留 1 个候选），按归一化概率随机采样返回 token id

resolveTokenizerPath(directory, configPath)
  → 优先 config.json 的 tokenizer_file（若存在）
  → 否则依次回退 tokenizer.txt → tokenizer.mtok

默认模型 config.json / llm_config.json
  → config.json: tokenizer_file = "tokenizer.txt", temperature = 0.6
  → llm_config.json: chat_template 末尾按 enable_thinking 条件分支：
      → enable_thinking is defined and not enable_thinking → "<|im_start|>assistant\n<think>\n\n</think>\n\n"
      → 否则 → "<|im_start|>assistant\n<think>\n"
  → Android aasc_mnn_jni.cpp: 开启思考且首 chunk 未以 "<think>" 开头时先补发 "<think>\n"，与 PC GPU 输出对齐
  → 同步更新 .manifest.json 与三份模型清单摘要
```

## PC GPU 动态 KV Cache 扩容与 token 上限对齐 Android（2026-12-05）

```text
DesktopLlmExecutor.execute(message)
  → 单条文本长度 <= 1,048,576 字符
  → maxTokens = max_completion_tokens ?? max_output_tokens ?? max_tokens ?? 4096
  → 校验 1 <= maxTokens <= 131072

Qwen35VkRuntime { max_seq_, base_max_seq_=4096, max_storage_buffer_range_ }
  → init(): 记录设备 maxStorageBufferRange；按 base_max_seq_ 分配 buf_k_cache_ / buf_v_cache_
  → ensure_kv_capacity(needed_seq, valid_seq_to_preserve):
      → needed_seq <= max_seq_ → 直接返回 true
      → needed_seq > 262144 → 返回 false
      → target_seq = 从 max_seq_ 翻倍直至 >= needed_seq（封顶 262144）
      → 校验单 buffer 字节数 6 * target_seq * 2 * 256 * 4 <= max_storage_buffer_range_
      → 分配新 new_k / new_v；若失败则清理新 buffer 并保留旧 buffer 返回 false
      → 若 valid_seq_to_preserve > 0：
          → 通过 vkCmdCopyBuffer 将 6 层各自的 [0..valid_seq_to_preserve) 拷贝至新 buffer 对应层偏移
      → 若 valid_seq_to_preserve < target_seq：仅新分配零初始化区域或由后续写入覆盖
      → 替换 buf_k_cache_ / buf_v_cache_，更新 max_seq_ = target_seq
      → 原地 vkUpdateDescriptorSets 更新 ds_qk_ (bindings 5,6) 与 ds_gqa_ (bindings 2,3)
  → reset_state():
      → 若 max_seq_ > 8192：重建回缩至 base_max_seq_ (4096) 并更新 ds_qk_ / ds_gqa_
      → vkCmdFillBuffer 清零全部持久状态与 KV Cache

llm-worker.cpp
  → maxTokens 默认 4096，校验 1 <= maxTokens <= 131072
  → preparePrompt(): 允许输入 <= 262144 tokens
  → prefill 前：ensure_kv_capacity(prompt.ids.size() + 1, 0)
  → decode 每步：pos = count + generated - 1；若 pos + 1 > gpu.max_seq() → ensure_kv_capacity(pos + 1, pos)
```

## PC GPU 兼容 MNN 3.6.1 新图结构与 FP16/FP32 Scale（2026-12-05）

```text
Q4Linear { in_c, out_c, q4_off, q4_bytes, alpha_off, alpha_bytes, q4_data, alpha_data, alpha_fp16 }
  → q4_ptr() 返回 q4_data（非空）否则 mapped_ + q4_off
  → read_alpha(group_idx, offset, scale)
      → alpha_fp16=true: 从 uint16_t[2] 解码 IEEE754 FP16 → float offset, scale
      → alpha_fp16=false: 从 float[2] 直接读取 offset, scale

parse_q4_conv(op, mapped, out)
  → 识别 quanParameter.scaleStorage == "FP16" 或 alpha_bytes == out_c*(in_c/64)*4 → alpha_fp16 = true
  → 否则校验 alpha_bytes == out_c*(in_c/64)*8 → alpha_fp16 = false
  → 校验 q4_bytes == out_c*in_c/2 且偏移在 mapped 范围内，绑定 q4_data / alpha_data 指向 mmap

Qwen35Model::load(model_dir)
  → 遍历 oplists：
      → Convolution:
          → /lm/lm_head/Linear → lm_head
          → /layers.<l>/self_attn/q_gate_proj/ → L.q_gate_proj（新图拆分项）
          → 其他既有线性层映射保持不变
      → LayerNorm: 原有 input_norm / post_attn_norm / la_norm / q_norm / k_norm / final_norm 保持不变
      → RoPE (/layers.<l>/self_attn/FusedRoPE):
          → 读取 main.q_norm.gamma[256] → L.q_norm
          → 读取 main.k_norm.gamma[256] → L.k_norm
      → LinearAttention: 原有 conv1d_w / neg_A / dt_bias 保持不变
  → 拆分 Q/Gate 合并：
      → 若全部 6 个 Full Attention 层均为 q_proj(2048) + q_gate_proj(2048) 且同 scale 精度：
          → 分配 fused_qg_storage_（每层 8 heads × [256 Q 行, 256 Gate 行] 交错拷贝 Q4 行与 alpha 行）
          → 将 L.q_proj 更新为 out_c=4096 并指向交错缓冲
      → 否则要求旧图布局：全部 Full Attention 层 q_proj(4096) 且无 q_gate_proj
  → 严格校验：
      → 旧图 parsed_convs == 187 或新图 parsed_convs == 193
      → final_norm.size() == 1024 && lm_head.out_c == 248320
      → 全部 6 个 Full Attention 层 q_norm.size() == 256 && k_norm.size() == 256

Qwen35VkRuntime / Qwen35CpuRuntime / Qwen35GlesRuntime
  → 所有 Q4 权重与 alpha 访问统一改走 Q4Linear.q4_ptr() 与 Q4Linear.read_alpha()
  → 不改动任何 Vulkan/GLES shader 与推理前向流程

llm-worker.cpp 分词器加载
  → resolveTokenizerPath(directory, configPath):
      → 若 config.json 含非空 tokenizer_file 且文件存在 → 使用 directory + "/" + tokenizer_file
      → 否则依次检查 tokenizer.mtok、tokenizer.txt，取首个存在文件
  → MNN::Transformer::Tokenizer::createTokenizer(tokenizerPath)

默认 Qwen3.5 MNN 模型目录（qwen3.5-0.8b-claude-opus-distilled-mnn）
  → revision = "heretic-20261205-fp32-mnn361"，10 文件 / 551,174,015 字节（含 tokenizer.mtok 与 tokenizer.txt）
  → 同步更新 res/models/llm/manifest.json、llm-model-definitions.json、offline-model-catalog.json 与目录内 .manifest.json
```

## Intel 桌面 v2 推理内核（2026-12-04）

```text
原始 v2 着色器源码（四行 uint32 + subgroupAdd GEMV 与 8-token + subgroupAdd GEMM）
  → 3rd/mnn-llm-test/vk_llm/shaders/llm_q4_gemv_v2.comp, llm_q4_gemm_v2.comp
prepare-gpu-inference.js / build_linux.sh
  → glslangValidator --target-env vulkan1.1 + spirv-val → spv_llm_q4_gemv_v2, spv_llm_q4_gemm_v2
Qwen35VkRuntime::init
  → 读取 AASC_LLM_KERNEL(auto|v2|v3) 与 vkGetPhysicalDeviceProperties2(SubgroupProperties)
  → Intel(vendorID==0x8086) && COMPUTE subgroup BASIC+ARITHMETIC && subgroupSize>=8 && 非强制v3
      → 创建 v2 GEMV/GEMM 管线，kernel_name="v2-intel-subgroup"
  → 非 Intel / 能力不足 / 管线创建失败 / 强制v3
      → 回退 v3 GEMV/GEMM 管线，kernel_name="v3-uvec4"
llm-worker ready 事件与每次推理 metrics → 透出 kernel 字段，保留原有字段与多模态/mRoPE 契约
验证 → 独立 CLI 对照 CPU FP32 与 v3（logits 余弦、6/6 token 与 64+32 速度）
     → 正式构建先在 build/desktop-gpu 验证图文与文本，通过后再原子更新 runtime/linux-x64 并跑正式网关自测
```

## 原图处理（2026-12-04）

```text
原图字节 → 根据内容检测 PNG/JPEG/WebP → 解码为 RGB → 检查尺寸、数量、上下文及资源上限
WebP → 本机 WebP 解码库 → RGB 像素；解码库缺失或数据错误 → 明确报错，不丢弃图片
原始宽高 + 模型 patch/merge + 最多169个图像 token + 单边最多48个网格 → 按比例误差及预算选出32倍数目标宽高
目标宽高 → 图像缩放、归一化、矩形 patch 网格与插值位置权重 → GPU 视觉特征
图文块 + 图像网格 → 视觉嵌入、三轴 mRoPE 位置 → 记录下一多模态位置
每生成一个 token → KV 缓存位置按 token 数增长；旋转位置从下一多模态位置增长
文字请求 → 验证原有位置与输出行为不回归；多图 → 独立累计网格位置
视觉尺寸不支持、数据错误或超过资源限制 → 显式错误，不静默丢图
```

状态：已授权并实现，真实验收结果见对应task。以下以当前代码契约为准。

```text
服务器本机LLM缺省 → llm.desktopGpuEnabled=false
带type的配置消息 → config.set成功 → 全控制端权威值同步
关闭 → 本机代次退休、请求结束及进程释放；重新启用、网关使用计数非零 → 单次恢复GPU执行器
详细契约 → server-llm-media-search.md
```

桌面语言采用自研Vulkan内核，视觉采用固定官方MNN Vulkan buffer模块。当前固定模型无deepstack；图像注入image_embeds及模型位置角度，Tokenizer启用LLM_USE_JINJA。

```text
视觉原始Net、无KV缓存Attention节点 → 保持Q/K/V/Mask与输出索引
原Attention → Q/K/V转为按头布局 → GPU MatMul(Q,K转置)/sqrt(headDim)
注意力分数、原Mask → 相加 → GPU Softmax → GPU MatMul(probability,V)
结果 → 还原原布局及动态形状 → 原后继节点
改写只在内存进行，原模型文件及固定摘要保持；GPU runtime显式绑定原外部权重文件
CPU独立参考 → 原始融合Attention；正式GPU → 等价基础算子，逐层与最终向量核对
```

## 已有声明

```text
asr.init / reset / recognize / isReady / getMode
asr.readWavFileFromPath / readWavFileFromBuffer
voiceprintService.extractEmbedding / release / dim
voiceprintStore.getDb / add / remove
LlmRouter.displays / requests / acquire / release
LlmGatewayService.validateRequest / startRequest / cancel
config.get / set
```

## 执行对象

```text
DesktopGpuClient { process, ready, pending, queue, activeRequest, lastError }
DesktopGpuRequest { type, requestId, operation, payload }
DesktopGpuEvent { type, requestId, backend, device, text, embedding, error }
DesktopGpuRuntime { supported, ready, backend, hardwareDevice, modelId, error }
DesktopLlmExecutor { runtime, modelId, contextLimit, activeRequest, queue }
```

## 准备与启动

```text
已确认的目标平台、内核源码白名单、着色器、固定模型清单 → 正式构建脚本
正式构建脚本 → 编译并验证硬件 GPU 可执行程序 → 项目运行资源目录
运行中的资源更新 → 写请求独占临时文件 → 原子rename程序与动态库 → 最后原子替换清单
代码根AASC_CODE_ROOT或当前模块根 → 定位运行程序与动态库；稳定数据根AASC_PROJECT_ROOT → 定位模型
服务启动 → 识别 Android 策略 → 桌面目标读取 GPU 默认策略
GPU 默认策略、稳定项目根、模型目录 → DesktopGpuClient
原生进程 → 探测物理设备与驱动能力 → 选择受支持的 GPU 后端及精度
无硬件 GPU或只有软件 Vulkan → 对应 runtime 不可用、保存诊断错误
硬件设备、模型校验、引擎创建全部完成 → ready 事件 → 更新对应能力
配置参数变更 → 现有 AASC 消息校验 → config.set → 广播规范化后的权威值
连接初始化 → 补发当前权威配置；未收到配置 → 明确的 GPU 本地默认值
```

## 音频与 ASR

```text
HTTP 音频 Buffer 或历史文件路径 → 验证格式、采样率与通道 → 16k 单声道浮点样本
文件路径 → 异步读取、复用Buffer解码；非WAV → ffmpeg管道，不阻塞Node事件循环
原10MiB PCM16上传 → GPU Float32编码最大32MiB Base64，避免格式扩展后误缩短原支持时长
过大输入或无效 WAV chunk → 拒绝；非 16k 输入 → 音频规范化
空样本 → 空结果或现有明确错误，不调用模型
样本、语言、ITN、requestId → 有限队列 → 已就绪的 GPU ASR runtime
样本 → Fbank、LFR与CMVN → 容量受控的推理/分块 → GPU 结果 → CTC 文本
识别文本 → 原有内容过滤、声纹门控与语音输入处理 → 保留既有响应契约
达到队列上限 → 忙碌错误；未就绪 → 不可用错误
GPU 初始化或执行失败 → 带请求 ID 的错误；不创建 CPU 模型
```

## 声纹

```text
注册或既有识别链路的音频 → 统一音频规范化 → VoiceprintFrontend
特征、requestId → GPU ERes2Net-base → embedding
embedding → 检查512维、有限数值和有效范数 → 普通数组
注册请求、embedding → 原有 voiceprintStore.add → 原有权威库同步
已有识别链路的embedding、权威库、当前阈值 → 余弦匹配 → speaker及诊断分数
未命中 → speaker为空并沿用原门控；失败 → 不写入声纹库
释放请求 → 排空或终止对应执行进程 → ready清除
```

## 本机 LLM

```text
llm-server任务启动、本机模型清单 → DesktopLlmExecutor(displayId="server-gpu") → 原有网关执行节点
GET /v1/models → 返回基础模型项（自动路由）+ 当前就绪设备分项 "<modelId>(@<displayId>)"（如 "<modelId>(@server-gpu)"）
Chat或Responses请求 → parseModelTarget(body.model) 解析末尾 "(@<displayId>)" → validateRequest
  → modelName 解析规范 modelId；目标设备优先取模型名后缀，其次取 X-AASC-Display-Id，缺省走自动路由
  → 下发执行器的 llm.request 使用规范 modelId；OpenAI 响应 model 字段保留客户端原请求名
  → 指定设备离线/未就绪/未加载该模型 → 直接返回明确错误（503/409/429），不静默切换设备
显式Android目标 → 原有显示端路由；本机目标(server-gpu) → 已就绪的桌面GPU执行器
桌面未指定目标且本机GPU就绪 → 优先本机GPU(server-gpu)；原Android显式路由及其CPU能力保持
不支持的模型或无效图片 → 明确能力错误；有效图片 → GPU视觉链路；不得丢弃内容或回退CPU
文本消息、system角色、思考选项 → 模型聊天模板 → tokenizer → promptIds
图片data URL → 格式与大小验证 → 请求独占图像资源 → 按模型规则预处理
视觉权重与GPU视觉执行器 → 图像特征、位置网格及模型要求的中间特征
promptIds、图像占位与特征 → 图文embedding与多模态位置编码；固定模型不启用deepstack
图文embedding、位置编码 → GPU语言模型prefill与decode
promptIds、生成预算 → 校验上下文总量与prefill容量 → 分块prefill
本请求重置状态 → GPU prefill → 逐token decode → 按UTF-8边界输出chunk
结束token或预算用尽 → completed与usage → 释放请求占用
HTTP响应出口 → normalizeUsage(result.usage)（缺失时不伪造）
  → 非流式 Chat: 顶层输出 usage { prompt_tokens, completion_tokens, total_tokens }
  → 流式 Chat SSE: finish_reason=stop 帧后、[DONE] 前追加 choices:[] + usage 帧
  → Responses API: 顶层输出 usage { input_tokens, output_tokens, total_tokens }
客户端断开或活动超时 → cancel(requestId) → 下一个安全边界停止
取消后的迟到事件 → 忽略；下一个请求 → 独立重置模型状态
```

## 故障与清理

```text
llm-server首个实例启动 → 桌面GPU执行器初始化；后续实例 → 引用计数增加
最后实例停止 → 取消本机请求、释放GPU执行器；再次启动 → 新执行器
正式运行清单、平台、文件尺寸及SHA256 → 启动前核验；损坏资源 → 明确失败
手机页面连接 → 配置应用后定期查询轻量GPU状态；断线 → 清除查询计时器
模型加载完成后的实际设备与后端 → 既有gpuInferenceStatus广播 → 控制端刷新
```

```text
worker退出、模型错误、GPU设备丢失 → 对应能力ready清除 → 拒绝受影响请求
请求超时 → 取消或终止对应worker → 清理pending、计时器与队列占用
请求可重试策略 → 有界重建；不得自动重放已经输出的生成请求
桌面LLM取消/崩溃后ready=false → 服务存活时最多两次延迟重建 → 再上报ready供路由准入
重建不重放旧请求；连续初始化失败 → 保留错误，等待任务重新启动
任务停止或服务退出 → 停止接收 → 清理worker及GPU资源
构建与发布状态 → 只标记最终实际影响的产物；未构建不复位已有true
```

## 自测

```text
临时配置、临时库、可控假worker → 验证请求隔离、队列、超时、崩溃、取消和无CPU回退
真实硬件设备与固定模型 → 验证ASR文本、历史声纹兼容和LLM中文生成
正式运行目录 → 验证模型、运行库、文件清单、缺失资源错误
普通Android分流回归 → 既有请求语义保持；未覆盖的平台 → 明确列为未验收
```

## GPU图片能力与速度证据核查（2026-12-03）

```text
模型清单中的visual.mnn及visual.mnn.weight → 证明模型包包含视觉资源
独立APK图片验收、主runtime与mllm的cpu配置 → 记录官方MNN路径的既有图片支持
自研GPU CLI文本prompt、forward输入token_ids、文字embedding查表 → 记录当前仅文本实现
原实现缺少视觉执行、特征注入及位置处理 → 解释历史测速只有文本；正式链路已补齐
文本GPU测速报告 → 仅作为文本prefill/decode历史证据
历史v2最快记录、当前v3源码 → 正式默认选型前分别核对版本与目标设备复测
用户追加图片GPU接入 → 补齐视觉执行与图文融合；原“仅文本首轮”建议失效
正式图片端到端验收 → 分别统计视觉编码、图文prefill、首token及decode
```

## 移动GPU权威配置

```text
GpuInferenceConfig { enabled, asr, voiceprint }
GpuInferenceOptions { backend, smooth }
缺少配置 → backend=opengl-mrt4-fp16、smooth=false
backend选择集合 → opengl-mrt4-fp16、vulkan-mrt4-fp16
控制端setGpuInferenceConfig、displayId → 校验enabled、两项backend与布尔smooth → normalizedConfig
normalizedConfig → 设备稳定ID状态 → config.set持久化 → 全部控制端同步、仅目标设备应用
控制端连接初始化 → gpuInferenceConfigs设备集合；显示端连接初始化 → 该设备gpuInferenceConfig
未收到配置或设备关闭 → 不自动准备语音模型；protocolVersion非2 → 提示更新APK
显示端收到快照 → 异步原生GPU配置桥 → 串行配置处理与加锁引擎换代
活动请求 → 持锁执行至结束；配置换代等待该锁 → 新请求使用实际已生效引擎
实际backend、GPU设备、smooth调度方式与错误 → 回传运行状态
设备启停、统一HTTP派单、迟到回调与重连 → 详见device-speech-inference.md
旧APK缺桥 → 提示更新；不能报告已生效
```

## 移动ASR与声纹

```text
移动Node识别入口 → 现有AASC显示端请求 → APK原生ASR/声纹
ASR模型与配置 → OpenGL MRT4-FP16或Vulkan graphics MRT4-FP16
声纹模型与配置 → OpenGL MRT4-FP16或新增Vulkan graphics MRT4-FP16
GPU引擎创建及预热成功 → 就绪；失败 → 对应能力错误，不启动CPU模型
注册、完整音频匹配、分段后重提取 → 同一个GPU声纹提取契约
多人分割、embedding及聚类 → 分开职责；移除旧diarization隐藏的CPU embedding重复加载
GPU后端切换 → 512维声纹库和当前阈值保持
smooth=false → 普通优先级与正常提交批次
smooth=true → 请求低优队列或上下文、缩小GPU提交块
无硬件低优支持 → 回报小块调度实际状态
```

## 移动LLM

```text
Android或Offline节点LLM请求 → 现有官方MNN CPU文本及图片流程
GPU语音配置变更 → 仅更新ASR与声纹，不改变LLM backend
用户既有LLM核数与亲和性 → 沿用现有CPU policy
历史835文本测速 → 支持保留CPU选择；不作为新集成或图片性能验收
```

## DeX真机验收与共享EGL生命周期

```text
手机当前MainActivity显示屏 → 保持原displayId；验收不得迁移到默认屏
仅debug构建 → 提供GpuInferenceTestActivity；校验独立测试APK与主APK签名一致
DeX指定显示屏启动测试Activity → 复用主应用进程 → 从测试APK加载验收类
测试类、当前Context、唯一runId → 逐项执行并落盘进度及最终报告
正式release构建 → 不包含测试Activity和测试入口
ASR与声纹各自EGLContext/Surface → 独立创建、释放；共享EGLDisplay → 留给进程管理
每次推理 → 保存调用线程当前EGL状态 → 绑定自身上下文 → 完成后恢复
ASR和声纹同时OpenGL → 推理均成功 → 切换ASR到Vulkan → 声纹OpenGL继续成功
再切换声纹到Vulkan → ASR继续成功；保留512维历史声纹兼容与移动LLM CPU图文验收
```

```text
DeX验收每项开始 → 主线程Choreographer记录帧间隔 → 后台执行加载及推理 → 移除回调
帧间隔样本 → 记录样本数、平均/p95/最大间隔及超过33ms帧数
同一设备后端、防卡顿开关各一轮 → 记录观察值，不把单次帧耗时声称为长期性能保证
```

```text
APK构建 → 在profile构建目录创建临时目录 → TMPDIR与Gradle java.io.tmpdir指向该目录
Kotlin编译 → 使用Gradle进程内策略 → 不继承旧Kotlin daemon的/tmp配额与错误临时目录
```

```text
桌面默认执行路径 → 仅正式runtime平台目录并始终校验manifest
正式资源缺失 → 清晰失败，不查找或启动build目录中的实验程序
独立测试显式executable参数 → 允许指定测试构建，不绕过正式默认部署契约
```

```text
prepare:gpu-inference发现MNN源码缓存缺失 → 克隆官方仓库至build/third_party/MNN并检出固定revision
已有缓存revision不符 → 明确拒绝，不重置或覆盖已有缓存改动
缓存满足revision → 复用本地源码，不访问网络；构建后正式运行只依赖平台资源清单
```

```text
Adreno540真机原始声纹conv3x3 SPIR-V链接失败 → 独立原生graphics探针分离linear/conv/pool
仅声纹conv片元shader → glslang -Os生成等价SPIR-V → 保留mediump与四个FP16输出
其余shader → 保留既有无优化编译，避免旧Adreno Compute优化器已知问题
SPIR-V校验、实际pipeline创建及完整embedding数值通过 → 才纳入正式APK
```

```text
Debug验收Activity → 要求android.permission.DUMP及同签名测试APK
ADB shell已授予DUMP → 可以启动DeX验收；普通第三方应用 → 由Android权限检查拒绝启动
```

```text
分割区域 → GPU提取各区域embedding → 计算余弦相似度矩阵
每个区域初始独立簇 → 每轮合并平均相似度最高的两簇，并按簇大小更新相似度
AUTO人数 → 最佳相似度小于0.5时停止；已知1—5人 → 合并到min(指定人数,区域数)
最终簇 → 连续编号 → 合并同编号相邻片段 → 保留原保护性声纹后处理
固定人数不能按“最多人数”处理；该小规模宿主聚类不创建CPU embedding模型
```

```text
GPU推理/换代/释放 → 仍由引擎锁保护句柄
AsrEngine的handle/options与VoiceprintEngine的options → volatile只读发布
网页5秒状态查询 → 仅读volatile ready/backend/device/error → 不等待正在推理或换代的锁
JVM并发用例 → 持有两个引擎监视器时仍能及时读取状态，不加载GPU模型
```

```text
桌面图像请求临时根 → 显式TMPDIR，或稳定AASC_PROJECT_ROOT/tmp/gpu-inference
没有稳定根环境变量 → 开发源码根/tmp/gpu-inference；不默认依赖系统/tmp配额
请求开始 → 异步创建临时根及请求独占目录 → 写图像 → 完成/失败/取消后仅清理该目录
```

```text
旧CPU状态协议查询ASR metadata → policy/preferBig也通过volatile发布
currentPolicy/runtimeSnapshot → 不等待GPU推理锁；旧协议不能让GPU模式下的页面状态查询阻塞
```

## Windows x64 Qwen 图文推理

```text
prepare(win32-x64):
  校验固定 MNN revision，生成并验证 LLM/ViT 着色器
  编译分词器、权重映射、WIC、Vulkan 为 aasc-llm-worker.exe
  写入 runtime/win32-x64/bin 和包含尺寸、SHA256 的平台清单
start:
  校验本平台精确文件名和摘要，Windows 启动 exe，Linux 保留原 so
  映射两份权重，读取 llm.mnn 中旋转频率与 Gather 索引
  对文本与视觉分别调用同一选卡函数
    忽略无计算队列、版本不足、非独显/核显的设备
    按 NVIDIA、独显、本地堆容量降序，平分时保留首个
  Windows 图片由 WIC 解码为 RGBA，执行 ViT 与文本 Vulkan
  ready 返回设备、设备本地堆容量、backend；失败沿用状态通道
```

## 桌面模型自动准备

```text
桌面清单读取 → 本地定义不存在时补入内置桌面模型；保持其他已有模型
开启或启动时已开启 → 合并重复准备请求，按本次控制器标识隔离旧回调
  按固定模型定义逐项核对普通文件大小和 SHA-256
  命中 → 复用
  未命中 → 撤销旧缓存就绪标记，通过 HTTPS 下载到独占暂存目录，限制实际字节数
           按文件报告进度，失败退避重试，最多三次
           文件校验通过 → 同盘原子安装，保留用户其他文件
  全部通过 → 原子写入 .manifest.json，模型可用
  网关使用计数 > 0 → 启动本机执行器
关闭 → 取消传输和重试、释放 GPU，保留已校验文件
```
