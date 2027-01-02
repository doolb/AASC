# 变更日志

### Windows 原生程序

- ✅ [2027-01-02] language_resources.hpp 支持 Windows 只读文件映射与卷号、文件索引共享。MinGW x64 编译通过，Wine 和 Linux 各通过 27,324 项数值校验并合成中文 WAV。

### 微软 TTS Vulkan 独立测试

- ✅ [2026-12-13] 完成纯 C++17 文本前端阶段 4–5 全量收官：实现完整晓晓 plain/SSML 文本前端并与自研声学引擎融合为单一零依赖可执行文件 `aasc_tts_worker`（1.2 MiB），接入 `tts-cpu.js` 彻底消除 Node.js 文本前端常驻内存（总 RSS 564.6 → 212.2 MiB，-62.4%）。
  - 新增 `cpp_frontend/chinese_tone.hpp`、`cpp_frontend/english_pronouncer.hpp`、`cpp_frontend/ssml_parser.hpp`、`cpp_frontend/prosody_encoder.hpp`、`cpp_frontend/test_stage4.cpp`、`cpp_frontend/build_stage4.sh`，更新 `aasc_tts_worker.cpp`、`build_aasc_tts_worker.sh`、`3rd/tts-server/tts-cpu.js`、`release/offline-release-status.json`（`servicePackage: true`）及 `docs/spec/dll-frontend-replica.md`、`docs/design/dll-frontend-replica.md`、`goal/tts.md`。
  - **阶段 4 验证**：29/29 全场景用例（21 plain + 8 SSML）与 JS 基准 100% 零差异通过；完整 `XiaoxiaoFrontend` 加载 131.97 ms、初始 RSS 25.62 MiB、148 字中位数 31.94 ms；ASan/UBSan（29/29 零错误）与 Android ARM64 (API 24, NDK r28c) 交叉编译通过。
  - **阶段 5 端到端验证**：`aasc_tts_worker --self-test`（27,324 项）、原生协议 5/5、`npm run test:tts-cpu`（HTTP 12/12 + 内置任务 6/6）、`npm run test:tts-cpu:real`（138 次真实合成）全部通过；短句/148 字长句/SSML 输出 WAV 与旧 JS 前端路径 **100% 逐字节一致**；一体化 Android ARM64 `aasc_tts_worker_android` 零警告编译通过。
  - **实测收益**：独立纯 C++ 进程 RSS 仅 **55.22 MiB**（合成后 **87.75 MiB**）；完整 HTTP 服务启动 **590.2 ms**（vs 旧 1152.9 ms）、总 RSS **212.22 MiB**（vs 旧 564.58 MiB，净降 352.36 MiB）、短句热态 **407.5 ms**（vs 旧 966.6 ms）。

- ✅ [2026-12-13] 完成纯 C++17 零外部依赖文本前端阶段 3（中英文 POS/英文 RNN + 中文多音字 RNN + 87 中文/13 英文只读 `mmap` CRF + `CPhoneme` + 27 属性/3 域表 FCS 发音规则），全量加载仅 39.0 ms、RSS 11.3 MiB。
  - 新增 `cpp_frontend/pos_tagger.hpp`、`cpp_frontend/polyphony.hpp`、`cpp_frontend/fcs_rules.hpp`、`cpp_frontend/test_stage3.cpp`、`cpp_frontend/build_stage3.sh`，同步更新 `docs/spec/dll-frontend-replica.md` 与 `docs/design/dll-frontend-replica.md`。
  - 逐项零差异对照 JS 前端：`0x053e84` 大写与 `Lu`/`Ll` **65,536/65,536**、跨语言 POS **256/256**、ZhCN POS **7** 句/**55** 词、EnUS RNN POS **5** 句/**51** 词、ZhCN 多音字 RNN **5** 序列/**50** 符号（`maxConfDiff=0.00e+00`）、87+13 CRF **13/13**（`maxConfDiff=0.00e+00`）、FCS 发音规则 **5** 组/**33** 词/**8** 次命中全通过。
  - 实测：加载 **39.002 ms**、加载后 RSS **11.336 MiB**（峰值 HWM 28.203 MiB）、20 词多音字密集句（POS+RNN+CRF+FCS）中位数 **1.672 ms**；通过 ASan/UBSan 及 Android ARM64 (API 24, NDK r28c) 交叉编译验证。

- ✅ [2026-12-13] 完成纯 C++17 零外部依赖文本前端阶段 2（`0d7d40` 句界/引号 + 只读 `mmap` TN 网络/匹配/原 CRT 排序剪枝 + `CNEDetector` + `CVocabTrie`/`POSTWORDBREAKER` 管线），阶段 1+2 全量加载 RSS 仅 19.7 MiB。
  - 新增 `cpp_frontend/sentence_producer.hpp`、`cpp_frontend/tn_network.hpp`、`cpp_frontend/tn_matcher.hpp`、`cpp_frontend/ne_detector.hpp`、`cpp_frontend/post_wordbreaker.hpp`、`cpp_frontend/test_stage2.cpp`、`cpp_frontend/build_stage2.sh`，同步更新 `docs/spec/dll-frontend-replica.md` 与 `docs/design/dll-frontend-replica.md`。
  - 逐项零差异对照 JS 前端：8 项全 BMP 字符谓词 **65,536/65,536**、`0d7d40` 句界 **14** 请求/**28** 段、ZhCN+EnUS TN **17/17**、完整 `PostPipeline` + `NormalizedOriginWord` **18** 句/**384** 词来源/**42** 规范化（含 `[break=100ms]` 与 `sp:default`）、跨度合并 **4/4** 全部通过。
  - 实测：阶段 1+2 全量加载 **76.225 ms**、RSS **19.699 MiB**（峰值 HWM 28.941 MiB）；148 字长句中位数分句 **0.028 ms** + 后分词规范化管线 **22.357 ms**；通过 ASan/UBSan 及 Android ARM64 (API 24, NDK r28c) 交叉编译验证。

- ✅ [2026-12-09] 完成纯 C++17 零外部依赖文本前端阶段 1（`mmap` 语言资源容器 + 全 65,535 BMP 折叠 Huffman 词典 + BLSTM 分词器 + 扁平数组 FST 白名单），RSS 降至 25.3 MiB。
  - 新增 `cpp_frontend/language_resources.hpp`、`cpp_frontend/lexicon.hpp`、`cpp_frontend/wordbreaker.hpp`、`cpp_frontend/fst_whitelist.hpp`、`cpp_frontend/test_stage1.cpp`、`cpp_frontend/build_stage1.sh`，同步更新 `docs/spec/dll-frontend-replica.md` 与 `docs/design/dll-frontend-replica.md`。
  - 逐项零差异对照 JS 前端：BMP 折叠 **65,535/65,535**、字符类 **65,536/65,536**、ZhCN+EnUS 词典 **202/202** + **44/44** 属性组 + **68** 变调词对、BLSTM **119/119** 句（**4,877/4,877** 标签 + 128/128 修复）、FST **160,994** 状态 / **282,208** 转移及 **241/241** 句 **653/653** 跨度全通过。
  - 实测：全量加载后 RSS 仅 **25.328 MiB**（对比 Node.js 前端 ~414 MB），148 字长句中位数 BLSTM **13.131 ms** + FST **0.153 ms** = **13.296 ms**；通过 ASan/UBSan 及 Android ARM64 (API 24) NDK 交叉编译验证。

- ✅ [2026-12-09] 完成全自研零外部依赖纯 C++17 声学引擎（去 `libonnxruntime.so` / `libsonic.so`，PC x86-64 + Android ARM64 通用）并接入默认 `tts-cpu.js`。
  - 新增 `export_pure_cpp_weights.py`、`aasc_tts_engine.hpp`、`aasc_tts_worker.cpp`、`build_aasc_tts_worker.sh`，修改 `3rd/tts-server/tts-cpu.js`、`.gitignore`、`tests/tts-cpu-native.test.js`、`tests/tts-cpu.integration.js`。
  - 产物 `weights.bin` 仅 **5.08 MiB**、二进制 **350 KB**，`ldd` 零第三方库依赖且通过 Android ARM64 NDK 编译验证；独立启动 **49.1 ms**（比 ORT 快 6.2 倍）；内联纯 C++ Sonic 与 `libsonic` **68/68 字节一致**。
  - 实测：8 组 Wine SSML 与 3 组短/中/长真实 WAV 全部 **0 采样差**；纯声学短/中/长句 **388.8 / 1408.8 / 4067.4 ms**（全线快于 ORT 444.4 / 1648.0 / 4530.5 ms，中句快于 Wine 1484.7 ms）；HTTP 热态短句 **346–414 ms**（快于 Wine ~45%），峰值 RSS 降至 **432 MB**；AASC HTTP **12/12**、内置任务 **6/6**、原生协议 **5/5** 与 138 次真实服务集成回归全通过。

- ✅ [2026-12-08] 优化原生 C++ CPU 声学引擎：启用硬件 SSSE3 `pmaddubsw` 4 列展开向量化与 LSTM 缓冲复用，保持 `floatMaxAbsError = 0.0` 且全场景提速 16%–22%。
  - `native_cpu_worker.cpp`、`build_native_cpu_worker.sh`：x86-64 编译增加 `-mssse3`，`Matrix::multiplyInto` 使用硬件 `_mm_maddubs_epi16` + `_mm_madd_epi16` 4 列展开，预分配 LSTM 循环缓冲，并新增 `TTS_CPU_THREADS` 声码器线程数参数（默认 `1`，多线程时自动关闭 `allow_spinning`）。
  - 实测对比：短句（2.79s）`555.6 → 442.0 ms`（**-20.4%**，比 Wine `720.3 ms` **快 39%**）；中句（10.35s）`2192.5 → 1840.1 ms`（**-16.1%**）；长单段（27.19s）`5348.3 → 4174.1 ms`（**-22.0%**）。
  - 验证通过：`test_native_cpu_worker.py` 双模式 `floatMaxAbsError = 0.0`、`tts-cpu-native.test.js` 5/5 全部通过。

- ✅ [2026-12-08] 完成 Intel HD 610 Vulkan GPU 声码器测速原型及 Wine / 原生 C++ CPU / Vulkan GPU 三方基准实测。
  - 新增离线实验文件 `export_vocoder_vk_weights.py`、`vulkan_vocoder_bench.cpp`、`build_vulkan_vocoder_bench.sh`、`shaders/vocoder_{conv,element,gru_project,gru_recur}.comp`（构建产物与导出数据位于 `.cache/vocoder-vk/`，不影响生产服务）。
  - 实测结论（Intel Celeron 3865U + Intel HD 610）：Vulkan FP32 完整跑通 `vocoder.onnx` 且与 ORT CPU `corr >= 0.9999999999`（`maxAbsError <= 2.19e-5`），但短/中/长句（2.79s/10.35s/29.13s）Vulkan 耗时 563.9 / 2176.7 / 6289.1 ms 慢于单线程 ORT CPU（320.6 / 907.2 / 2512.8 ms）；端到端短句原生 C++ CPU（555.6 ms）快于 Wine（720.3 ms），中/长句 Wine（1484.7 / 3384.3 ms）快于当前单线程原生 CPU（2192.5 / 5348.3 ms）。确认该核显不宜切 GPU，保留原生 CPU 为默认。

- ✅ [2026-12-08] 放开 HTTP `/api/tts` 原生 plain 路径的 Emoji（`\p{Extended_Pictographic}`）准入。
  - 修改 `native_plain_request_text.mjs`、`tests/test_native_plain_request_encoder.mjs`；实测 HTTP `POST /api/tts` 请求 `你好😀世界，测试一下！`（免授权原生 C++ worker）返回 126,646 字节 WAV，与 Wine 参考 `.cache/reference-VjyfEa` **0 采样差**；前端 18/18、AASC HTTP 12/12、内置任务 6/6 全通过。

- ✅ [2026-12-08] 统一 plain/SSML 后端 PCM 规则（原 DLL `0f68d8` + `0f5e00`）、放开原生 C++ 256 段上限并补齐扩展区汉字（如 `𠮷`）支持。
  - `native_cpu_worker.cpp`、`cpu_worker.py`、`tests/test_ssml_audio.py`、`3rd/tts-server/tests/tts-cpu-native.test.js`：统一所有请求的向零截断 int16 转换与段首尾 300 采样清零（`plain` 与 `ssml` 输出逐字节一致），并将 `native_cpu_worker.cpp` 合成段数上限由 `64` 对齐为 `256`（新增 65 段测试）。全 21 档语速 `-10..10` 对照 Wine 精确等长档位由 `3/21` 增至 **`11/21`**，最大采样差由 `144` 降至 **`21`（0.875ms）**，最低相关系数升至 **`0.999758`**。
  - `native_plain_request_text.mjs`、`native_mixed_context_encoder.mjs`、`native_han_lexical_fallback.mjs`、`native_han_phone_codec.mjs`、`tests/test_native_plain_request_encoder.mjs`：汉字范围扩展为 `\p{Script=Han}` 并兼容代理对长度，`我叫张𠮷，你好！` 与 Wine 参考 `.cache/reference-2bpzZm` **30/30 编码器 ID 完全一致**。
  - 验证通过：Python **52/52**、Node **499/499**、AASC HTTP **12/12**、内置任务 **6/6**、原生 C++ 协议 **5/5** 全部通过。

- ✅ [2026-12-08] 按用户确认将 AASC `tts.server` 默认引擎由 Wine 切换为独立 CPU（`experimental: false`，保留 `wine`/`linux` 回退），并将 `3rd/tts-server/models/onnx-cpu/` 下 102 个纯预解密 ONNX/权重/清单文件（7.62 MiB，不含编译二进制 `native_cpu_worker`）提交至仓库。
  - 改动文件：`src/apps/server/modules/task-engine/builtin-tasks/tts-server.js`、`tts-server.test.js`、`3rd/tts-server/tts-cpu.js`、`tts-cpu.test.js`、`3rd/tts-server/.gitignore`、`release/offline-release-status.json`（`servicePackage: true`）、`3rd/tts-server/models/onnx-cpu/*.onnx|*.bin|bundle.json`。
  - 验证通过：AASC HTTP **12/12**、内置任务 **6/6**、原生 C++ worker 协议 **5/5** 全部通过。

- ✅ [2026-12-08] 实现去 Python 运行时：新增一次性 ONNX 预解密导出器与纯 C++17 原生声学 Worker（链接系统 `libonnxruntime` + `libsonic`），运行时免 Python、免授权。
  - 新增 `export_onnx_cpu_bundle.py`、`native_cpu_worker.cpp`、`build_native_cpu_worker.sh`、`tests/test_native_cpu_worker.py`、`tests/compare_native_cpu_worker.py`、`3rd/tts-server/tests/tts-cpu-native.test.js`，修改 `3rd/tts-server/tts-cpu.js`、`package.json`、`.gitignore`、`tests/tts-cpu.test.js`。
  - 预解密导出包 `3rd/tts-server/models/onnx-cpu/`（103 文件 / 7.83 MiB，含 215 KB `native_cpu_worker`，已忽略不入 Git）；`tts-cpu.js` 检测到预解密包与原生二进制后直接启动 C++ worker，无需 Python 与 `AASC_TTS_MODEL_LICENSE`（缺失时自动回退 Python）。
  - 验证通过：原生 C++ vs Python 双模式 **16/16 WAV 逐字节完全一致**（float32 误差 0）；8 组 Wine SSML WAV 全部 **0 采样差**（相关系数 `0.99865–1.000000`）；原生 worker 独立启动 **191.3ms**、整服务启动 **0.81–0.91s**、峰值 RSS 降至 **474 MB**（-79 MB）；AASC HTTP **12/12**、内置任务 **6/6**、原生协议 **5/5** 及 **137 次真实合成**（`.cache/service-L4bmgT`）全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-08] 补齐 SSML 音频层静音插入与段级语速联动，并完成同机 CPU vs Wine 基准与最终替换验收。
  - `cpu_engine.py`、`native_rate.py`、`cpu_worker.py`、`native_mixed_context_encoder.mjs`、`native_ssml_request_encoder.mjs`、`native_han_frontend_worker.mjs`、`native_han_frontend_client.mjs`、`text_frontend.mjs`、`3rd/tts-server/tts-cpu.js`、`tests/test_ssml_audio.py`、`3rd/tts-server/tests/tts-cpu.test.js`：前端透传每段 `silences: [{ phoneIndex, durationMs }]` 与 `segmentRates`，声学引擎基于编码器第 2 输出 `durations` 在精确帧边界插入 `round(durationMs * 24)` 零样本，并还原原 DLL Sonic 前 PCM 截断转换与段首尾 300 采样清零，支持段级 Sonic 浮点倍率变速。
  - **8 组真实 Wine SSML WAV 对照**：**8/8 全部 `0` 采样差**，波形相关系数 **`0.99865–0.9999999998`**（含 `break-strengths`、`break-time`、`prosody-rate`、`mixed-ssml` 等）。
  - **10 组多场景高密度真实文本 WAV 对照（最长 29.125s / 699,000 采样）**：**10/10 全部 `0` 采样差**，波形相关系数 **`0.9772–0.99999997`**。
  - **同机基准（`npm run benchmark:tts-cpu`，默认 `win_saturate=True`）**：就绪 CPU **1.41s** vs Wine **12.14s**（快 8.6 倍）；2.64–2.79s 音频热态 CPU **399–480ms** vs Wine **625–732ms**（快 32%–39%）。
  - 验证通过：Python **50/50**、Node **499/499**、AASC HTTP **12/12**、内置任务 **6/6** 及正式模型 **137 次真实合成**（`.cache/service-bYwioy`）全部通过。Wine 默认与 CPU experimental 暂保持，等待用户确认是否切换默认。

- ✅ [2026-12-08] 打通独立 CPU SSML 主链（共享工作线程 + HTTP `/api/tts` `ssml` 入口）并通过 8/8 组真实 Wine SSML 编码器对照验收。
  - `build_sentence_reference_worker.cjs`、`capture-reference.js`：增加离线隔离 `--raw-ssml` 采集模式（不改生产 `worker_tts_windows.cpp`），采集 `break-strengths`、`break-time`、`p-s-segments`、`prosody-rate`、`style-default`、`style-cheerful`、`say-as-chars`、`mixed-ssml` 共 8 组真实 Wine SSML 参考（`.cache/ssml-refs-manifest.json`）。
  - 新增 `native_ssml_request_encoder.mjs`、`native_ssml_context.mjs`、`tests/test_native_ssml_request_encoder.mjs`，修改 `native_default_prosody.mjs`、`native_kind_request.mjs`、`native_mixed_context_encoder.mjs`、`native_han_frontend_worker.mjs`、`native_han_frontend_client.mjs`、`text_frontend.mjs`：接通 `<break>`、`<p>/<s>`、`<say-as>` 拼读、`<prosody rate>` 与 `<mstts:express-as style>`（`0ddcc8`）上下文，复用单一工作线程实例提供 `prepareSsml` / `ssmlToPhonemeChunksAsync`。
  - `3rd/tts-server/tts-cpu.js`、`3rd/tts-server/tests/tts-cpu.test.js`：`POST /api/tts` 支持显式 `ssml` 字段（与 `text` 互斥，`text` 继续保持原 plain 契约，含 `{ text: '<speak>你好</speak>' }` 返回 422）。
  - 验证通过：Wine 真实 SSML 对照 **8/8 组、11/11 段** 音素 ID 与速度张量 100% 一致；Python **45/45**、Node **498/498**、AASC HTTP **11/11**、内置任务 **6/6**、188 基线 **188/188**、6 组英文 **6/6**、5 组首停顿 **5/5** 及真实 HTTP `/api/tts` SSML 合成冒烟（24kHz WAV / 3.188s）全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-08] 获用户授权实现参数化 Windows 16 位饱和量化乘加（默认开启），并补齐 SSML/韵律桥接、全 65,535 BMP 词典折叠与 FCS 剩余属性 `9/14–16/21–24`。
  - `win_sat_encoder.py`、`cpu_engine.py`、`cpu_worker.py`、`tests/test_win_sat_encoder.py`、`3rd/tts-server/tts-cpu.js`：新增 `WinSatEncoder`（NumPy 整数归约 + 稀疏高风险相邻对逐对 int16 饱和修正，激活复用 ORT），支持 `win_saturate` 参数与 `TTS_CPU_WIN_SATURATE` 环境变量控制（默认开启 `True`），并在 `/api/tts/status` 暴露 `winSaturate`。8 个 Wine 缓存编码器样本最大绝对误差 **`2.38418579e-7`**、时长差 **`0`**、推理 **19.5–130.4 ms**；全语速 `-10..10`（`.cache/rate-e2e-UitFES`）端到端对比消除此前 `+300` 采样（+1 帧）偏差，`speed=0` 采样差 **`0`**、波形相关系数 **`1.000000`**、平均绝对 PCM 误差 **`0.68`**，`speed=-5/+10` 同样 `0` 采样差，全 21 档相对时长差收敛至 **`-0.062%..+0.033%`**。
  - `native_ssml_parser.mjs`、`native_ssml_prosody.mjs`、`tests/test_native_ssml.mjs`：新增独立 SSML/XML 解析器（覆盖 `<speak>`/`<voice>`/`<p>`/`<s>`/`<prosody>`/`<break>`/`<say-as>`/`<phoneme>`/`<mstts:express-as>`、实体与作用域继承，拒绝 DTD/畸形 XML/超限输入）及 `0dcd40`/`0ddcc8`/`0fb704` 停顿与 style 韵律桥接（15 项专项测试全通过）。
  - `native_lexicon.mjs`、`native_pronunciation_rules.mjs`、`tests/test_native_lexicon_bmp_fold.mjs`、`tests/test_native_pronunciation_rules.mjs`：按原 `0x053f30` NLS 表补齐全部 71 处 BMP 差异，全 65,535 非零 BMP 码元逐项零差异；按 `0x18019b720` 补齐 FCS 剩余属性 `9/14–16/21–24`。
  - 验证通过：Python **45/45**、Node **483/483**、AASC HTTP **10/10**、内置任务 **6/6**、Wine 188 基线 **188/188**、6 组英文 **6/6**、5 组首停顿 **5/5** 及正式模型 **137 次真实合成**（`.cache/service-PCxeI5`，含 12 并发 4.78s、6 英文并发 2.39s、74.5s 长文 11.39s、断连/强杀恢复与原客户端）全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 完成全语速 `-10..10`（全部 21 档）多段中英混语独立 CPU 服务与 Wine 端到端对比验收，并将全 21 档语速曲线校验接入正式集成测试。
  - 采集 `今天天气很好，欢迎来到这里。Hello world, 2026年12月7日！` 全 21 档 Wine 参考（`.cache/rate-e2e-UitFES`），确认 21 档编码器输入与 `speed=0` 完全一致、全部 21 档 WAV `fmt ` 头部与 Wine 逐档一致。
  - 独立 CPU 服务全 21 档输出与 Wine 逐档对比：`-10..-7` 均与原版一致钳位至 1/3 倍速（Wine 17.3386s / CPU 17.3747s），`-7..10` 严格单调加速（至 `speed=10` Wine 2.8813s / CPU 2.8875s），全 21 档相对时长差稳定在 `+0.09%..+0.26%`（对应 `speed=0` 时因已排除的 16 位饱和乘加多 1 帧 12.5ms 按各档倍速等比缩放）。
  - `3rd/tts-server/tests/tts-cpu.integration.js` 将语速校验由 5 档扩展至全部 21 档 `-10..10`，正式模型服务回归 **137 次真实合成**（`.cache/service-7OWAG3`）全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 完成第三批 6 组真实场景 Wine 对照，修正 FCS 空词无符号类别、`ZhCN.mixlingual.dat` 单字符符号回退（`@`）及 `0dd1ec` 换行分段状态校验。
  - `native_pronunciation_rules.mjs` & `tests/test_native_pronunciation_rules.mjs`：将 `0x18019c2c8` 空词大小写类别由 `-1` 对齐为原 DLL `uint32` `0xffffffff`（`4294967295`）。
  - `native_kind_request.mjs`、`native_english_word_encoder.mjs`、`native_mixlingual_encoder.mjs`：对主 ZhCN 词典无读音但命中 `ZhCN.mixlingual.dat` 的单字符符号词（如 `2560×1440@144Hz` 中的 `@`→`at`）走混语编码，不影响未命中符号（如 `AI/ML` 中的 `/`）。
  - `compare_plain_request_encoder.mjs`：接受 `0dd1ec` 对因换行在非句末终止标点（`：`、`；`）切分段落返回的 `S_FALSE(1)`。
  - 验证通过：第三批 6 组真实场景（`reference-f20Sks`、`reference-pxDGN3`、`reference-BcyUQZ`、`reference-PmgXM0`、`reference-kpnwAi`、`reference-4GztHF`）**6/6** 全阶段严格一致；累计 16 组高密度/极限日常场景 **16/16**、188 基线 **188/188**、6 组英文 **6/6**、5 组首停顿 **5/5**、Python **32/32**、Node **459/459**、AASC HTTP **10/10**、内置任务 **6/6** 及正式模型 **121 次真实合成**（`.cache/service-Ag7eMw`）全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 还原域专属 FCS 发音规则表（`ZhCN.address.dat` / `ZhCN.name.dat` / `ZhCN.message.dat`）、FCS 空发音静音词与单字“一”跨词小数变调规则。
  - `language_resources.mjs` & `native_pronunciation_rules.mjs`：按原 `0x18019b476..0x18019b558` 加载 `address`/`name`/`message` 域专属 FCS 规则表（`source=14`），域表存在键时优先执行且不回退默认表；同时支持 `rule.value === ''` 空发音规则生成静音词（如 `增速-12.5%~+8.3%` 中的 `#负数标识#`）。
  - `native_mixed_context_encoder.mjs` & `native_default_prosody.mjs`：支持 FCS 空发音静音词（`kind=0, syllables=0, fcsSilent=true`）。
  - `native_han_phone_codec.mjs`：精确限定单字 `一` 跨词固定第一声仅在邻接小数点 `<digit>点` / `点<digit>` 时生效，修复 `1号院`（`yi2`）与 `192.168.1.100`（`192` 的 `yi4` 与 `.1` 的 `yi1`）。
  - 验证通过：第二批 6 组高难度真实场景（`reference-w56BHk`、`reference-aEEDfN`、`reference-sPMAUO`、`reference-cJnX9L`、`reference-hSy87p`、`reference-qtkBXv`）**6/6** 全阶段严格一致；第一批 4 场景 **4/4**、188 基线 **188/188**、6 组英文 **6/6**、5 组首停顿 **5/5**、Python **32/32**、Node **459/459**、AASC HTTP **10/10**、内置任务 **6/6** 及正式模型 **115 次真实合成**（`.cache/service-pI3f2D`）全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 还原 TN 规范化内嵌 `[break=Nms]` 静音词展开与句中停顿全链路（打通电话号码 `400-800-1234` 与长编号 `2026001`）。
  - `native_normalized_origins.mjs` / `native_post_pipeline.mjs`：新增 `stripNativeInlineBreaks` 剥离独立或粘连词尾的 `[break=<N>ms]` 标记，将停顿时长 `inlineBreakMs` 附加到紧邻前词，保持 POS 规范化子词分组完整性的同时在默认韵律清零该前词 `guardA`。
  - `native_default_prosody.mjs` / `native_mixed_context_encoder.mjs`：在 `0fb704` 首阶段除首静音外按 `inlineBreakMs` 插入句中 `kind=3` 静音词，并标记前词 `hasBreakFlag=1` 经 `0dd694`（`applyNativeBreakFlag`）输出 `state=4, level=4`（声学 `br3`）；第 3 阶段静音投影对已有 `kind=3` 标 `special=true` 避免重复插入。
  - `post_prosody_reference.mjs` / `compare_plain_request_encoder.mjs`：允许并严格核验首阶段句中 `kind=3` 静音词位置与全 4 阶段静音变化。
  - 验证通过：`reference-3dxLsw`（`请于2026-12-07 09:30拨打400-800-1234，订单号NO.2026001，折扣3/4（约75%）。`，1 段 / 59 码元 / 223 编码器 ID / 4 阶段静音 `29→33→33→37→37`）全阶段严格一致；4 组高密度日常场景 **4/4**、188 基线 **188/188**、6 组英文 **6/6**、5 组首停顿 **5/5**、Python **32/32**、Node **459/459**、AASC HTTP **10/10**、内置任务 **6/6** 及正式模型 **109 次真实合成**（`.cache/service-BuiZJP`）全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 还原非实体含数字词 `sp:default` 规范化、非汉字无候选跨语言 POS 回退及单字 `一` 跨词小数变调上下文。
  - `native_post_origin.mjs` / `native_post_pipeline.mjs` / `native_normalized_origins.mjs`：对未命中 NE 但含数字的普通词（如版本号 `v2.1.0-beta` 中的 `2.`、`.0`）自动附加 `sp:default` 属性与默认词性，经 `normalizeNativeEntity(network, word.text, 'sp:default')` 规范化并投影 `attribute='sp:default'`。
  - `native_kind_request.mjs`：混语原始词中主 ZhCN 词典无 POS 候选的非汉字词（如 `AI/ML` 中的 `/`）回退 EnUS 跨语言 POS 候选映射（`/` → `80:SYM`）。
  - `native_han_phone_codec.mjs` / `native_mixed_context_encoder.mjs`：为单字 `一` 提供左右至多 2 个无标点间隔的连续中文邻字上下文（如 `二 点 一 点 零`），使跨词小数/版本号中的 `一` 保留第一声且不影响跨词 `不` 与多字数词。
  - 验证通过：3 组高密度真实日常场景 Wine 参考（`reference-9BjCUr` 复杂英文序数/撇号/连字符/斜杠/版本号、`reference-EfxONF` 多音字/儿化/轻声/一不、`reference-9q0NGF` 中文引号/书名号/破折号/省略号/感叹问号换行）**3/3** 全阶段严格一致；既有 188 基线 **188/188**、6 组英文 **6/6**、Python **32/32**、Node **459/459**、AASC HTTP **10/10** 与内置任务 **6/6** 全部通过。另定位 `reference-3dxLsw`（电话号码 `400-800-1234` / 订单号 `2026001`）中 `sp:telephone` 规范化内嵌 `[break=100ms]` 生成句中 `kind=3` 静音词，列入下一轮推进。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 复刻原 DLL `0x1800dca80` 停顿预处理剩余阶段（`0dcd40` 显式停顿、`0dd694` 标志停顿、`0de1a4` 同词组绑定）并打通 `0dd1ec` 标点链非零状态锁支持。
  - 新增 `native_break_preprocess.mjs`，实现 `applyNativeExplicitBreak`（覆盖 `-6..-1` 强度与边界锁）、`applyNativeBreakFlag`（`hasBreakFlag=1 && stateLocked=0` 设 `state=4, level=4`）与 `applyNativeGroupBind`（同非零 `groupId` 相邻词设 `state=1` 并锁定状态）。
  - `native_punctuation_chain.mjs` 放开 `stateLocked ∈ {0, 1}` 且 `guardB === stateLocked` 的非零状态锁输入，已锁定词不被中间/句末标点覆盖 `state`/`level`；`native_default_prosody.mjs` 在句尾定级之后依次接入 `applyNativeBreakFlag` 与 `applyNativeGroupBind`。
  - 新增 `tests/test_native_break_preprocess.mjs`（4 组专项用例覆盖全分支与 6 阶段串联）；Python **32/32**、Node **459/459**、AASC HTTP **10/10**、内置任务 **6/6** 及真实 Wine 参考 `reference-9xoCs0` / `reference-m2PzwF` 全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 将 `StreamingConv` 升级为 $O(N)$ 精确滑动窗口流式卷积，消除解码器长单段 $O(N^2)$ 历史重复计算。
  - `streaming_ops.py`：`StreamingConv` 改用基于全局 padded 坐标的滑动窗口上下文缓存（流进行中缓存长度严格小于 `effective = (kernel - 1) * dilation + 1`），仅对新产出窗口对应的精确切片执行卷积，支持任意 `kernel`/`stride`/`dilation`/`pads`/`groups` 及极短 1 帧分段（含 `stride > chunk_len` 跨帧跳过）。
  - `tests/test_streaming_ops.py`：新增 5 组不同核尺寸、步长、膨胀率、分组与极短分段在 `numpy`/`onnxruntime` 双后端与全量 ONNX Conv 的等价断言与缓存上界断言。
  - 验证通过：Python **32/32**（原 31）、Node **455/455**、AASC HTTP **10/10**、内置任务 **6/6** 及正式模型 **105 次真实合成**（`.cache/service-EFrcKD`）。与优化前 `.cache/service-J0eiAb` 的全部 **71/71 个 WAV 文件逐字节完全一致**；本机观测 148 字长单段（29.16 秒）耗时由 3832ms 降至 2859ms（-25.4%），74.5 秒长文由 7731ms 降至 7265ms，101.3 秒超 1024 字符混语长文由 12479ms 降至 11591ms。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 打通超 1024 字符长文本原生前处理与多段合成链路（最高 8192 字符 / 256 段 / 16384 总音素），并通过真实 Wine 超 1024 字符全阶段严格对照。
  - `native_plain_request_text.mjs` 与 `native_plain_request_encoder.mjs` 将 plain 请求长度上限由 1024 扩展至 8192、最大分句数设为 256、跨段总音素上限由 4096 扩展至 16384，同时保持单段 500 字符与 4096 音素上限不变。
  - `native_han_frontend_client.mjs` 与 `cpu_worker.py` 同步支持 `<= 256` 段与 `<= 16384` 总音素（仍保留单段 `<= 4096`、总时长 `<= 120s`、`MAX_AUDIO = 16 MiB` 及 HTTP `16 KiB` 保护），避免超 1024 字符中英混语/全角符号长文回退旧前端或报 422。
  - `capture-reference.js`、`reference_compare.mjs`、`case_pronunciation_reference.mjs`、`native_pos_chain_reference.mjs` 同步扩展离线长文本参考采集与解析上限；新采集超 1024 字符真实 Wine 参考 `reference-9xoCs0`（14 段 / 1064 码元 / 1778 编码器 ID / 56 次 `0fb704` 静音 / 5474 条大小写与 POS 事件）经 `compare:plain-request-encoder` 逐项严格一致。
  - 验证通过：Python **31/31**、Node **455/455**、AASC HTTP **10/10**、内置任务 **6/6** 及正式模型 **105 次真实合成**（含新增 1064 字符 / 101.3 秒混语全角符号长文 12.48s 合成、并发、断连/强杀恢复与原客户端；输出 `.cache/service-J0eiAb`）。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 扩展主词典多音节非汉字词编码，打通上标单位、数学乘除、罗马数字、希腊字母跨语言 POS 及 Emoji 编码器对齐。
  - `native_han_phone_codec.mjs` / `native_mixed_context_encoder.mjs` 解除非汉字主词典词的 `syllables.length === word.text.length` 限制（并跳过非汉字词的一/不变调校验），支持 `÷`（2 音节“除以”）、`×`（“乘”）、`Ⅱ`（“二”）、`😀`（4 音节“咧嘴笑脸”）等原 ZhCN 词典词。
  - `native_english_word_text.mjs` 将跨语言 POS 条件扩展至拉丁与希腊字母词（如 `α`→NOM）并排除 `\p{N}`（防止罗马数字 `Ⅱ` 误落入 EnUS 空候选）；`native_kind_request.mjs` 与 `native_plain_request_text.mjs` 放开上标数字、罗马数字、希腊字母及 `×÷±≤≥` 符号。
  - `reference-e8w9WK`（`面积10m²，计算2×3÷6，第Ⅱ章和α测试。`）全链严格一致，`reference-VjyfEa`（`你好😀世界，测试一下！`）54 个编码器 ID 与原 Wine 逐项一致；既有 6 英文 **6/6**、188 基线 **188/188**、5 首停顿 **5/5**、Python **31/31**、Node **455/455**、AASC HTTP **10/10** 与内置任务 **6/6** 全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-07] 通过阅读原 DLL 关键代码还原 TN 同代价分支与 FCS 属性 1/4/7 大小写类别，扩展全角符号、主词典发声符号词与 500 字符单段支持。
  - 按 `tn-render.c` `FUN_1801c7b48` 将 `native_tn_builder.mjs` 的 `selectTnText` 同代价分支比较由 `<` 修正为 `<=`，还原同代价后分支优先出队（如 `sp:math` 中 `2+3=5` 的 `+` 优先于 `加`）。
  - 按 `embedded-full.asm` `0x18019b720`/`0x18019c2c8` 将 `native_pronunciation_rules.mjs` 属性 1/4/7 从误猜字长修正为原大小写类别函数（`-1/120/110/90/70/50/30/5`），并补充全类别单测。
  - `native_mixed_context_encoder.mjs` / `native_han_phone_codec.mjs` 支持主 ZhCN 词典已有读音且 `kind===0` 的符号词（如 `&`→与、`+`→加）；`native_kind_request.mjs` / `native_default_prosody.mjs` / `native_plain_request_text.mjs` 解除 127 字符单段上限至原版 500 字符（`classified.length <= 512`），放开全角书名号/括号/破折号/中间点及 `\p{S}` 常见温度/货币/运算符号。
  - 4 组真实场景新 Wine 参考（`reference-KHZAxR`、`reference-XxG9Vn`、`reference-VX0v9Y`、`reference-yTyYtX`）**4/4** 严格一致；既有 6 组英文 **6/6**、188 基线 **188/188**、5 首停顿 **5/5**、多子句 `reference-m2PzwF`、Python **31/31**、Node **455/455**、AASC HTTP **10/10**、内置任务 **6/6** 及正式模型 **103 次真实合成**（含 12 并发、6 英文并发、74.5 秒长文本、断连/强杀恢复与原客户端）全部通过。Wine 继续默认、CPU 保持 experimental。

- ✅ [2026-12-06] 独立加载 `2052.INI` 停顿时长表并恢复每段 4 次 `0fb704` 后续静音词精确位置与时长投影。
  - 新增 `native_silence_config.mjs` 解析模型目录 `2052.INI` 的 `[SilenceLength]` 区段（`SpeakSessionStart=100`、`values=[0,0,10000,70,120,350,250,350,0]`），拒绝缺键、越界与控制字符。
  - `native_default_prosody.mjs` 与 `native_mixed_context_encoder.mjs` 在 `applyNativeSentenceEnd` 定级后经 `buildNativeSilenceEvents` / `applyNativeSilenceFull` 独立投影第 3 次 `0fb704` 后续静音词的位置、归属词、等级与时长。
  - `compare_plain_request_encoder.mjs` 升级为严格核验每段 4 次 `0fb704` 调用：stage 0（首静音）、stage 1（0 新增）、stage 2（配置表与后续静音精确位置逐项一致）、stage 3（0 新增）。
  - 新采集多子句含逗号/分号/引号/圆括号参考 `reference-m2PzwF`（3 段 / 12 阶段 / 8 处后续静音）与既有 5 组首停顿参考（6 段 / 24 阶段 / 7 处后续静音）全部严格一致；6 组新英文 **6/6**、188 基线 **188/188**、Python **31/31**、Node **455/455**、AASC HTTP **10/10** 与内置任务 **6/6** 全部通过。Wine 默认与 CPU experimental 保持。

- ✅ [2026-12-06] 复刻英文重音/连字符词形、主词典优先级、规范化子词语言与拉丁NLS折叠，统一工作线程主链并扩展服务准入。
  - 新增 `native_english_word_text.mjs`，解耦原始词跨语言POS条件与最终外语发音词形；`native_kind_request.mjs` 对规范化子词固定走主ZhCN词典候选并保留原两阶段POS顺序，主词典已有读音（`U/K/N/T/P` 等）优先保留，混语词典命中仍可后写回；`native_han_phone_codec.mjs` / `native_mixed_context_encoder.mjs` 补齐主语言ASCII读音桥。
  - 修复 `native_english_word_encoder.mjs` 单候选分支孤立重跑EnUS POS导致 `café`（`50:unknown`）失败的问题，统一走跨语言 `contextual(word, tag)` 并回退首候选；`native_case_pronouncer.mjs` / `native_cross_word_pronunciation.mjs` 支持重音与连字符词形。
  - 隔离调用原 `0x053f30` 穷举全BMP 65,535码元对照JS `toLowerCase()`：拉丁块（`<0x0250`）仅 `U+0130`（`İ`）不同（原函数保长映射单码元 `i`，JS展开为 `i+0307`），已在 `native_lexicon.mjs` 对齐并通过 `probe:dll-lexicon`（EnUS 2775 / ZhCN 2779 词条零差异）。
  - 收敛 `native_han_frontend_worker.mjs` 单段与 `plain` 多段统一复用单一 `loadNativeMixedContextEncoder` 实例，移除旧 `native_english_phrase_encoder.mjs` 漂移与重复加载；`native_plain_request_text.mjs` 放开已验证的重音拉丁、连字符词、内部点号缩写及URL/email，继续拒绝超127单段/表情/XML。
  - 6组新英文完整请求对照 **6/6** 通过（含 `café`、`well-known`/`mother-in-law`、`Dr.`、`U.S.A./U.K./U.N.`、`https://example.com`/`test@example.com`、`John's iPhone`）；188份基线参考与5组首停顿参考全部通过；Python **31/31**、Node **452/452**、AASC HTTP **10/10**、内置任务 **6/6** 通过；`3rd/tts-server/tests/tts-cpu.integration.js` 正式模型 **99次合成**（含12并发、6英文并发、74.5秒长文本、断连/强杀恢复与原客户端）通过。Wine继续默认、CPU保持experimental，后续静音位置/时长与声学数值差继续推进。

- ✅ [2026-12-06] 恢复原声学标点加载/连续消费、plain引号韵律及真实首停顿位置，接回现有CPU实验前端。
  - `native_acoustic_punctuation.mjs` / `native_acoustic_phones.mjs` 按原0f0350/0eff4c/0f2100/0f2284/0f1e50解析现有本地资源；实际24条有序标点和193条声学名称一致，保留重复首匹配、MISS丢弃、逐项比较原首priority及每行EF删3字节行为。原punc::88实际名为punc，不能为冒号臆造声学编号。
  - `native_default_prosody.mjs` / `native_mixed_context_encoder.mjs` 接原quote patterns、完整范围/锁/边界和标点连续消费；首停顿插在首个发音词前，保留前导引号/冒号及原范围索引。`native_kind_request.mjs` 在类别写回后执行普通发音规则，已分类标点不再误查FCS/RNN/CRF；同次冒号属性轨迹已核对。
  - 原188份基线参考（57汉字、20数字参考、74英文、37混语，含重复文本的不同同次采集）全部声学输入一致；28请求/92段的原来源、完整POS、类别、后端、标点/引号状态、第三声及全部编号/速度张量通过，覆盖嵌套/未闭合/首部引号、圆括号、所有格、连续标点和点串。四组新hook采集前后WAV SHA-256不变。
  - 正式模型服务95次合成、多段全语速、12并发/6英文并发/4多段字节一致、长文本74.5秒音频（本机7.66秒）、活跃断连、native强杀恢复和原AASC客户端通过；Python31/Node451、HTTP10/任务6通过。
  - 新完整追踪记录首次及后续0fb704调用：首候选与插入位置独立核验，后续只核验已有身份/插入种类及最终张量，具体静音节点位置/时长仍待独立投影；曾假设已就绪调用无变化，被原第三次调用推翻并更正文档，未过滤失败。任意非ASCII英文、连字符/带点缩写及规范化作用域、其他DOM与声学数值差仍继续实施；Wine默认、CPU experimental保持。模型/授权/参考/音频/二进制未提交，Offline仍待出包。

- ✅ [2026-12-06] 恢复晓晓plain请求原生产器并将已验证多段链接入现有CPU实验服务。
  - 新增 `native_sentence_producer.mjs` / `native_plain_request_encoder.mjs`，按原0d7d40恢复0/6/7 DOM、500上限、尾部空白、换行跳过和每请求独立/段间共享scanner；以真实UTF-16来源计算后段上下文，原148840只清外层结果，不能误当148850重置。
  - `capture-reference.js` 同次追踪实际7方法接口、DOM、游标、词链/POS/发音/韵律及各段张量；隔离参考worker不改生产worker、无预热请求。生产器7个成功请求通过，完整前端6个请求/61段（含250码元/50段）逐项一致。四组采集前后WAV SHA-256不变；引号样本仍未覆盖，不计为通过。
  - 长请求参考仅扩展encoder采集，完成清单显式声明上限并严格核验全部连续运行，保留decoder前10次限制，防止遗漏尾段冒充完整。
  - 原单段线程契约保持，新增多段原子回包、真实来源基址及逐段/总数验证；后段失败无部分交付。正式模型服务80次合成通过，多段5档语速、4路逐字节一致、原12并发/6英文并发、380字长文本（74.5秒音频/本机10.87秒）、活跃断连/强杀恢复及AASC原客户端均通过。
  - Python31/Node441、HTTP10/任务6通过。复杂引号/标点、其他DOM/模式、完整规范化/韵律及既有声学数值差仍继续复刻；Wine仍默认，CPU仍experimental。模型/授权/捕获/音频/二进制未提交，Offline产物状态保持未构建。

- ✅ [2026-12-06] 恢复晓晓mode0原句界、预读回退及跨调用引号/括号生命周期。
  - 新增 `native_sentence_scanner.mjs` 及四个 `native_sentence_scan_*` 模块，按原1bbf28/148680恢复负状态处理器、三词元历史、快照/队列、500上限和空白回退；`native_sentence_language.mjs` 只读取现有本地资源，不读取DLL或参考数据。
  - 164203条原句界的全部六字段及568417次原词元调用轨迹严格一致。新增214061条全BMP、嵌套引号/括号0–51层、缩写/撇号/点号、倒问号及500–1024边界；连续/reset双路共428122次句界及每次前后括号栈全部通过，没有跳过失败。
  - 首轮扩展71399项差异按原分支修正：后词负状态默认值、状态30/40的-4出口、空白预读、括号top>=0语义；剩余连续调用差异定位为原1bbf28保留八项引号状态，148850才清空。补生命周期自测，不以单句特判或过滤样本隐藏差异。
  - `dll-sentence-character-reference.c` 增加实际CRT导入；全65536码元/327680值通过。初轮ASCII CRT假设被0085推翻，改为公开Unicode十进制/White_Space属性及三种上标数字。原99特殊词全部495变体（含此前10条Unicode跳过项）通过匹配和实际词元核验。
  - 仅缓存已验证冻结词表的约束，避免每个词元重复遍历99条词表；可变数组改变后仍验证。单次本机观测：资源加载44.2ms，1000次11字句界528ms、22字英文192ms、499字汉字2763ms；不含文本/声学模型，不作为生产性能保证。
  - Python31/Node428、HTTP10/任务6通过，原同文本采集前后WAV哈希相同。新扫描器仍是独立研究入口；原请求生产器/DOM分段、复杂前端和服务贯通继续实施，Wine仍默认、CPU仍experimental。模型/授权/捕获/音频/二进制未提交，未构建或发布Offline产物。

- ✅ [2026-12-06] 恢复晓晓实际句子语言资源、Unicode配置和mode0词内状态，继续完整断句复刻。
  - `native_sentence_unicode.mjs` 从现有本地语言包解析263条16字节记录及UTF16池，恢复原20字节内存记录摘要和uint32打包代理键；全65536码元存在/元音查询与实际原配置一致。`sentence_language_reference.mjs` 严格核验13个方法、12张词表、括号开关及非空配置，其他十张额外词表均为空。
  - `native_sentence_abbreviation.mjs` 按原1b6650恢复数字前缀、旧大小写/元音和点号缩写；原混合小写无元音分支明确返回成功，修正初轮1524项差异后全部重跑。空配置及真实非空配置各150692项严格通过。
  - `native_sentence_word_machine.mjs` 恢复mode0点号20/30、撇号40、缩写50和括号70/71状态，保留首次回退、子串重启、出口status及大小写预读副作用。真实568417条词元事件全部逐字段一致；新增184080条词内专项在人工空资源/真实配置双路全部通过，原314419项回归通过。
  - 隔离探针及严格reader拒绝不完整输入/结束清单、未知资源、字段漂移和半批次；同文本探针前后WAV的SHA-256相同。Python31/Node420、HTTP10/任务6通过；新机器尚未替换服务拆段，外层句界、非零模式、任意输入及严格音频等价仍在实施，Wine仍默认、CPU仍experimental。模型/授权/捕获/音频/二进制未提交，未构建或发布Offline产物。

- ✅ [2026-12-06] 恢复普通中文RNN实际回填、未登录词原词典回退，并接回现有CPU实验服务。
  - `native_phone_compare.mjs`、`native_rnn_writeback.mjs` 按原1737a0/12cce0执行音素属性比较、候选原序首匹配、MISS回填和命中无匹配保留；47,252组比较与4,576组实际写回原函数对照零差异。同次真实RNN事件20/21核验输入、比较顺序和source21；9条新增追踪前后WAV哈希一致。
  - `native_han_lexical_fallback.mjs` 按原2132ac/21367c/175a50恢复最长前缀/首候选/source16；588组人工词典原函数对照一致。保留原POS空值，补回退后供FCS前词音素读取，缺字/容量截断不静默合成；真实“明天天”按“明天＋天”回退并核验完整查询及写回。
  - `native_han_context_encoder.mjs` 直接使用整句最终发音，恢复普通词的第三声与一/不作用范围，包含重复字和保持原文的WhiteListNER。42条中文请求的后端、原第三声组、编码器及速度张量一致；工作线程异步服务入口再次对42条原张量逐项核验。
  - `native_han_frontend_client.mjs`/`native_han_frontend_worker.mjs` 和 `text_frontend.mjs` 将正式资源1–127字纯汉字请求接入现有CPU实验前处理；串行复用、排队/活跃取消、超时、错误重建和关闭有6项专项自测。中文前处理冷启动约2.36秒，29条集内热请求最高82.5毫秒；范围限本机样本。
  - Python29/Node372全量自测、AASC HTTP10/内置任务6通过，含容量回退和127词边界用例。真实兼容服务59次合成及12路并发、长文本、断连/强杀恢复、原客户端通过，另13次新中文HTTP合成无削波且重复字节一致。
  - 新音频“一不小心”+300采样、“今天天气很好欢迎来到这里”-300采样；同长“音乐的乐”相关度约0.89755，其余同长新样本约0.94191–0.99999981。原完整规范化/韵律/语速及数值差异未完成；Wine继续默认，CPU继续experimental。没有实现已排除的16位饱和乘加；模型、授权、参考数据/音频/二进制不提交，未构建或发布Offline产物。

- ✅ [2026-12-05] 恢复中文FCS上下文发音、普通CRF覆盖及研究编码器的精确多候选/MM轻声。
  - `native_pronunciation_rules.mjs`、`native_context_pronunciation.mjs` 按原19b558/19b720与1a3c20恢复规则求值/逐词属性及CRF写回；`native_kind_table.mjs` 复用数字/字符串结果解析，`native_kind_request.mjs` 保留初始POS/FCS/最终发音并按需加载。`native_polyphony_rnn.mjs` 分离门槛头解析；RNN只验证已覆盖的不写回分支，有效候选未完成整句回填时明确拒绝。
  - `native_kind_predicate.mjs` 补数值有符号关系、前后缀及反向包含；原扩展探针334793组中333375组零差异，1418组其他非ASCII大小写仍明确未覆盖。普通汉字大小写谓词不再误拒绝。
  - `case-pronunciation-trace-hook.c` 新增精确/首项选音、词写回及FCS实际属性事件16–19，安装改为描述表；`compare_pronunciation_rules.mjs` 新增同次POS/属性/写回/后端对照。28请求（27文本）/48词通过103次属性、18次FCS及6次CRF覆盖；地道、朝阳及APPROPRIATE新增追踪前后WAV哈希一致。
  - `native_single_han_encoder.mjs`、`native_han_word_encoder.mjs`、`native_two_han_words_encoder.mjs` 先严格核验初始精确POS，再投影最终音素及MM轻声；16个中文单字/单词的后端/声学/速度输入一致。18个旧英文和23个旧中文双词共41样本回归通过。
  - Python29 / Node347及AASC CPU HTTP10、内置任务6项通过。8个正式模型独立CPU样本均同长、相关0.98951–0.99999969、无削波、串行重放一致；52–85ms仅指声学推理。既有其他词300/600采样及波形差异未消除，不代表完整音频等价。
  - 完整FCS属性/实体scope、RNN有效候选回填、任意文本/规范化/完整韵律及生产验收继续进行；Wine保持默认，不标记生产可用。文档/任务/待办同步，模型/授权/捕获/音频未提交；Offline各产物状态保持原值，未构建或发布APK。

- ✅ [2026-12-05] 恢复一般ASCII词多候选、大小写模式7及较长混语委托。
  - `native_english_word_encoder.mjs`、`native_cross_word_pronunciation.mjs` 将独立中文上下文选音扩展至1–127字符普通词；`native_case_pronouncer.mjs` 复用原模式1词典/词形提供器并恢复裸单字母拼读优先级，`native_spellout.mjs` 保留原字符查询。原词典&按同次原源/后端保留、声学映射为-；`native_mixlingual_encoder.mjs` 移除1–2字符限制，仍要求精确混语命中和唯一名称。
  - `compare_english_word_encoder.mjs` 分别以英文事件8/混语事件11严格核验来源；34个同次请求的词对象、源/后端和声学/语速输入一致，含实际大小写7请求/15片段，零调用不计覆盖。旧33短句、8后备词、8字母表回归及Python29 / Node335通过。
  - 8个独立CPU样本中6个同长；APPROPRIATE多300采样、KTV少300采样，相关0.6533–0.9992。仍有完整文本/中文/韵律及数值差异，Wine默认、Offline状态保持；模型/授权/捕获/音频未提交。
  - 整理 `docs/todo.md`，移除已恢复的旧阻断并归并真实剩余任务，历史结果保留在design/task/changelog，不再将已完成组件列为待实现。

- ✅ [2026-12-05] 恢复复合词模式1的多候选及词形片段发音。
  - 新增 `native_compound_fragment.mjs` 复刻原索引0选择、MISS和容量复制；`native_compound_pronouncer.mjs` 连接普通词典/词形提供器，研究编码器补组合后的条件音节化。新增原虚表探针 `probe:dll-compound-fragment` 与2项单测，6890项零差异，原组合10208项回归通过。
  - 6个新增及4个旧组合的20片段、原始组合和最终声学输入同次一致；Python29 / Node334、CPU HTTP10项/任务6项通过。四个独立CPU样本同长、相关0.8557–0.9912且串行复现一致；整体数值/完整文本仍未等价，Wine默认和Offline状态保持，未提交授权、模型、捕获或音频。

- ✅ [2026-12-05] 复刻长大写词的原优先级、大小写网络发音注解与条件音节化。
  - `native_english_word_encoder.mjs`、`native_case_pronouncer.mjs`、`native_syllables.mjs` 恢复复合词→大小写网络→拼读/LTS后备；支持本地网络生成的 `[...]/PRONUNCIATION`，以原19cd54判定整串是否需重切，替代此前逐组补全推导；较长词典单候选和拼读开放，长多候选继续保护。
  - `dll-syllable-reference.c`、`probe_dll_frontend.mjs` 增加原验证器对照，2851项零差异；16个新增请求源/后端/声学输入、旧19大写词、8后备词和33短句通过，Python29 / Node332通过。四个独立CPU合成三例同长，26字母表少300采样、相关约0.3635，仍未达到替换要求。模型、授权、捕获、音频未提交，Wine默认及Offline状态未变。

- ✅ [2026-12-05] 接通小写/首字母大写及混合大小写未知片段的独立LTS后备。
  - `native_english_word_encoder.mjs`、`native_case_pronouncer.mjs`、`native_syllables.mjs` 区分网络未命中与错误、原始片段发音与后续音节补全；修复OpenAI全局重切造成的硬边界回归，新增 `encodeIds`/`completeIds` 和同次事件8比较。22请求源/后端/声学输入、3个混合大小写中间提供者8片段一致；旧33短句、19大写词、原音节化2575项和Python29 / Node331通过。
  - 三个独立正式模型CPU后备样本同长，相关0.9713–0.9882；大写超过10字符、多候选/词形片段和完整中文/韵律及声学等价仍未完成，Wine默认、Offline状态保持，模型/授权/捕获/音频未提交。

- ✅ [2026-12-05] 接通受限复合词发音组合到独立研究编码器。
  - `native_compound_pronouncer.mjs` 复刻原筛选、音素计数及&拼接，修复发音失败后仍筛选的次序；增加原case事件15、直接探针和同次组合比较器，`native_english_word_encoder.mjs` 只开放小写单候选片段路径。人工10208项零差异，四请求8片段/4组合及源/后端/编码器/语速输入同次一致，Python29 / Node331及局部容量保护回归通过。
  - 四个新增追踪的Wine WAV哈希不变；独立正式模型CPU合成三例同长（相关0.9483–0.9872），foobars多600采样且截齐相关约0.354，串行首样本复现逐元素一致。一般英文、多候选/词形片段、完整中文/韵律和声学等价仍待完成，Wine默认及Offline状态不变，未提交模型、授权、捕获或音频。

- ✅ [2026-12-05] 恢复有界复合词分解的原入口及最终验证。
  - `native_compound_segment.mjs` 复刻长度/大小写入口、短段合并、片段数量和最终词法/评分，明确最终允许等于阈值；增加原人工片段探针和同次最终分解比较器。23680项原函数对照零差异；19参考477候选含3次成功/6片段一致，helloworld另10候选/2片段通过。
  - Python29 / Node328回归通过；最终片段发音、任意文本和生产验收仍未完成，Wine默认与Offline状态保持。

- ✅ [2026-12-05] 恢复有界复合词候选缓存、分割点选择及原始搜索。
  - `native_compound_candidate.mjs`、`native_compound_split.mjs`、`native_compound_search.mjs` 按原缓存、模式、严格评分及窗口/片段顺序执行；新增三组隔离直接探针、两组实际比较器和边界回归。人工候选51840项、分割38400项/347007调用、搜索3660项/6187片段/95343调用均零差异。
  - 19个真实参考477次候选和538个提供器的完整顺序、缓存和评分一致；Python29 / Node326、既有WAV哈希通过。入口、短段合并、最终分解及发音尚未验收，Wine默认与Offline状态不变。

- ✅ [2026-12-05] 恢复有界英文词形状态机、S/D变化及32类规则应用。
  - `native_english_inflections.mjs`、`native_compound_apply.mjs`、`native_english_morphology.mjs` 复刻末音素筛选、特殊追加、拼写修复和规则链；修复ably/ibly保留外层规则，增加隔离原函数探针和真实词形比较器。S/D6382项、规则12360项（含5000多规则）、词形9612项/22327查询均零差异；19个真实参考210调用、133查询、40输出一致。
  - Python29 / Node322回归和既有WAV哈希通过；外层复合词搜索、任意文本及生产验收仍未完成，Wine默认和Offline状态保持。模型、授权、捕获及音频均未提交。

- ✅ [2026-12-05] 按原优先级接入受限英文短句特殊词研究。
  - `native_english_phrase_encoder.mjs` 复用混语、单字母/双大写拼读及受限大小写回退，失败不回退普通词；同次对照 33 个特殊词短句及既有 73 个请求全部通过，19 句词级回归为 70 匹配/2 跳过。
  - 212 项混语回归和 Python 29 / Node 294 测试通过；两个实际 CPU 波形与 Wine 长度相同、相关约 0.989/0.982。长混语、未知缩写、完整韵律及音频数值等价仍未完成，Wine 默认和 Offline 状态不变。

- ✅ [2026-12-05] 扩展受限英文短句和标点研究，并核对 ORT 版本。
  - `native_english_phrase_encoder.mjs`、`compare_english_phrase_encoder.mjs` 对照 50 个无标点 2–6 词及 23 个两词标点请求，词链、发音和编码器/速度张量 73/73 一致；保留原双词无标点接口。Python 29 / Node 293 回归通过。
  - 隔离确认 Wine ORT 1.15.1；Linux ORT 1.15.1 与 1.29.0 的三个样本时长差相同，六词及带逗号样本的实际 CPU 音频仍分别少 600、多 300 采样。旧轮子仅在隔离副本清除可执行栈标志；正式依赖、Wine 默认和 Offline 状态未变，完整韵律与服务验收继续进行。

- ✅ [2026-12-05] 恢复受限英文多候选选择和双词声学输入。
  - `native_cross_word_pronunciation.mjs` 按词典首候选及精确词性覆盖复刻普通词选择；`capture:case-kind-quote-pipeline`、`compare:cross-word-pipeline` 在 19 个同次请求中对照 61 词（含 16 多候选），11 个特殊词跳过。
  - `native_two_english_words_encoder.mjs` 对照 27 个双词请求的词链、源发音、后端码及编码器/速度张量；3 个实际 CPU 样本长度相同，波形相关约 0.956–0.984。Python 29 / Node 290 测试和 212 混语回归通过；多词、完整韵律、声学等价及正式服务验收仍未完成，Wine 默认不变。

- ✅ [2026-12-05] 追踪原英文跨语言发音调用及长词混语覆盖。
  - 隔离对照 19 句、91 次混语查询，独立词典结果一致并发现长词命中；定位 121dd8/11fe30/11fdc0 及部分未处理的后备提供者，LTS 对 71 次源发音仅 56 次一致。未修改服务或模型，原读音选择仍在复刻，Wine 默认保持不变。

- ✅ [2026-12-05] 还原受限原语速参数并扩展英文类别研究。
  - `native_rate.py` 以系统 Sonic、原 float32 速度及 PCM WAV 格式提供单段/显式多段实验变速；W 的 21 档、中英数字短文本 15 档和按参考段界拆分的长文本 3 档完整 WAV 与 Wine 逐字节一致；缺库、格式及并发隔离由 `tests/test_native_rate.py` 验证。
  - `native_kind_request.mjs`、`compare_kind_raw_pipeline.mjs` 支持原拆段下受限英文多词词性和类别比较，19 请求/91 词/1911 属性一致；混语 212 请求回归一致。Python 29 / Node 286 项通过；独立段界、上下文发音、完整韵律和整体服务验收仍未完成，Wine 默认和 Offline 状态不变。

- ✅ [2026-12-05] 连通受限混语词典到研究编码器。
  - `native_mixlingual_encoder.mjs` 恢复已对照的中英音素名称、重音处理及原名称表查找；`capture:case-quote-pipeline` 和 `compare:mixlingual-batch` 对全部 56 个当前支持请求同次核验源查询、词对象、编码器及语速，研究英文入口委托一致；Python 25 / Node 286 回归通过。
  - 额外 10 个混语词 CPU 音频中 8 个长度相同、2 个不同，同长度最低波形相关约 0.97478；W/WA/WW 各有一处时长预测差异，四档 ORT 图优化均未消除。其他输入、完整韵律及服务验收仍未完成，Wine 默认和 Offline 状态不变。

- ✅ [2026-12-05] 还原原版混语词典的受限查询。
  - `native_mixlingual_lexicon.mjs` 从本机 `ZhCN.mixlingual.dat` 内存读取压缩词典并精确选择属性 80；`capture:mixlingual-probe` / `compare:mixlingual-probe` 对照 2756 个单/双字母大小写原查询，212 项命中、全部一致，隔离探针前后音频哈希一致；Python 25 / Node 282 回归通过。
  - 通过 DLL 追踪定位 `mixlingual` 优先覆盖及跳过映射；中英混语读音到编码器输入、其他 scope、完整前端及声学数值仍待验证，研究入口保留 W 保护，Wine 默认与 Offline 状态不变。

- ✅ [2026-12-05] 对照并接入受限英文短词拼读写回。
  - `native_english_word_encoder.mjs` 按原覆盖阶段处理受限单字母和双大写，确认完整表项与容量；专用路径将原分隔码转换为声学音节边界。14 个同次参考的源音素、后端码和编码器/语速输入一致；AI、US、AB 独立 CPU 波形长度相同，相关系数约 0.99999906、0.99841606、0.99999949。
  - 扩展 `case-pronunciation-trace-hook.c` 追踪原拼读、分发与词映射；65558 项拼读对照、音频哈希和 Python 25 / Node 280 回归通过。W、WA、MW 未进入原映射器，研究入口暂时保护 W/w 和含 W 双大写；原完整文本、韵律及声学数值仍未验收，Wine 默认和 Offline 状态保持不变。

- ✅ [2026-12-05] 独立加载原范围符号表并构造引号范围。
  - `native_quote_ranges.mjs` 从本地语言包验证并读取符号表；67228组人工输入、10条真实输入及13条跨阶段输入与原一致，涵盖嵌套与未闭合范围；音频哈希、Python25、Node187通过。
  - 原词链、已音节化音素及部分配置仍依赖参考，旧跨阶段追踪需重采；Wine默认及Offline状态不变。

- ✅ [2026-12-05] 从原音素码独立计算引号范围音节数。
  - `native_syllable_count.mjs` 从本地语言资源读取全部分隔属性，修复英文连字符多分隔符；15输入18阶段167词177音节与原一致，84事件39静音词、音频哈希、Python25、Node184通过。
  - 原范围对象和音素码仍来自参考，上游与完整韵律未完成；旧引号追踪需重采，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 串联受限引号范围到标点和静音阶段。
  - `native_quote_chain.mjs` 根据原入口范围及音节数处理标记与状态锁；16条输入19组同次追踪的165词、81事件和40静音词一致，含10范围、6触发；音频哈希、Python25、Node183通过。
  - 范围/音节和其他入口字段仍依赖原参考，非零锁和完整前端未验收；Wine默认及Offline状态不变。

- ✅ [2026-12-05] 串联受限标点、句尾、边界与静音词研究路径。
  - 同次对象身份映射及五路追踪在11条输入中10条通过，覆盖13组合、99词、46事件及33静音词；音频哈希、完整性负例、Python25、Node180通过。
  - 一条引号长句因原额外标记被明确拒绝，其他对象/配置及状态锁仍未完成；Wine默认及Offline状态不变。

- ✅ [2026-12-05] 独立生成受限静音时长事件并重建词链。
  - `native_silence_events.mjs` 从阶段入口词字段和配置生成事件；7条输入、10阶段的30事件与22个静音词与原逐项一致，音频哈希、Python25、Node176通过。
  - 入口词对象、配置和其他上下文尚未独立构建，旧追踪需重采；Wine默认及Offline状态不变。

- ✅ [2026-12-05] 对照受限静音时长前置候选。
  - `native_silence_candidates.mjs` 按原可跳过、读音指针和语言字段选择，7条输入10阶段的30候选顺序及22新词附加字段与原一致；音频哈希、Python25、Node175通过。
  - 上下文其他分支及原时长事件独立生成尚未完成，旧词链参考需重采；Wine默认和Offline状态不变。

- ✅ [2026-12-05] 验证受限静音词链重建。
  - `capture:silence-full` 同次关联原阶段词链及时长事件，`native_silence_full.mjs` 在7条输入、10阶段中重建22个静音词，69原词及30事件逐项一致；音频哈希、完整性负例、Python25、Node174通过。
  - 调用事件仍由原参考提供，其他对象字段及完整韵律未完成；Wine默认和Offline状态不变。

- ✅ [2026-12-05] 隔离验证特殊后续节点阻止静音插入。
  - `capture:silence-action-special` 暂构造并恢复后续词字段；3样本12阶段48事件中9次阻止插入与原DLL一致，重复模式回归、同句音频哈希、Python25、Node171通过。
  - 原特殊节点生成和完整韵律仍未完成；Wine默认和Offline状态不变。

- ✅ [2026-12-05] 对照原已有静音标记更新分支。
  - `capture:silence-action-repeat` 记录人工重复模式，暂改并恢复标记时长；3样本12阶段96事件中9次数值更新与独立实现一致，同句音频哈希及Python25、Node171通过。
  - 特殊后续节点及完整韵律仍待验证，旧静音动作参考需重采；Wine默认和Offline状态不变。

- ✅ [2026-12-05] 追踪并复刻受限静音标记动作。
  - `native_silence_action.mjs` 组合时长、已有标记和后续词条件；8次原参考采集、44阶段108事件一致，包含24次插入和极限语速，普通音频哈希、Python25、Node171通过。
  - 原已有标记更新和特殊后续节点未触发，完整韵律与服务替换仍未完成；Wine默认和Offline状态不变。

- ✅ [2026-12-05] 组合受限原标点阶段词链并验证真实调用。
  - `native_punctuation_chain.mjs` 组合前词定位、句中及句末转换；同次原追踪8条输入、11调用和73词的11项可观察字段一致，音频哈希、Python25、Node169通过。
  - 未覆盖配置、其他对象字段及后续静音插入仍在研究，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 独立复刻受控中间标点状态转换。
  - `native_punctuation_break.mjs` 覆盖状态保护、设置失败和属性配置比较，隔离原DLL 1920组一致，同句音频哈希、Python25及Node166通过。
  - 真实上层标点分类、属性构造和完整韵律仍待贯通，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 复刻原停顿阶段的受控前词查找。
  - `native_previous_pronounceable.mjs` 按原类别及虚方法返回值查找，隔离原函数5832组逐项一致，同句音频哈希、Python25、Node164通过。
  - 上游虚方法内部表示、标点等级及完整韵律仍待复刻，Wine默认和Offline状态不变。

- ✅ [2026-12-05] 独立复刻原停顿时长选择的受控路径。
  - `native_silence_duration.mjs` 处理显式时长、等级、上下文比例及覆盖；`capture:silence-duration` 和 `compare:silence-duration` 对照原DLL 32400组，普通参考音频哈希一致，Python25、Node162通过。
  - 停顿等级、插入及完整韵律仍待验证，Wine默认和Offline状态不变。

- ✅ [2026-12-05] 验证真实句子中的原实体规范化调用。
  - `capture:normalizer-trace` 增加原调用/成功写入/失败计数及结束握手；`compare:normalizer-trace` 对照六条真实句的10次无属性调用与25个输出词。
  - 计数缺失、写入失败、数量不符和尾行截断负例、Python25及Node137通过；属性约束、上游构造与完整韵律仍待完成，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 建立无额外属性的实体规范化研究路径及原版对照。
  - `native_normalizer.mjs` 按原作用域前缀、数字检查、默认回退与拆词处理；`capture:normalizer-reference`、`compare:normalizer-reference` 对照360组人工输入，99组产生293词，含144组留出。
  - 同句批量/非批量参考音频字节一致，Python25、Node136通过；属性约束、结构化输入和完整韵律仍待完成，研究路径未接服务，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 独立复刻原实体规范化的数字回退谓词。
  - `native_normalizer.mjs` 固定原CRT数字及上/下标UTF16集合；`probe:dll-normalizer-digit` 对照65536码元及1024组人工序列。
  - Python25、Node135通过；完整作用域回退、词输出及韵律仍待完成，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 对照研究词链的初始实体POS标签传播。
  - `native_word_chain.mjs` 增加显式标签模式，`word-chain-trace-hook.c` 记录原初始词标签，`compare:word-chain -- <目录> --tags` 对照四条完整参考的文本、类别和标签；旧参考缺标签时明确拒绝。
  - Python25、Node134通过；上下文词性重写、其他属性及韵律仍待完成，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 在研究实体首命中中对照原POS标签。
  - `native_ne_detector.mjs` 从选中顶层简单属性按资源定义的POS编号提取标签；`probe:dll-ne-attributes` 的73组原输出包含20次命中和7项属性对，实体参考522组的336处命中标签一致。
  - 普通模式556组回归、Python25和Node133通过；未知属性标志明确拒绝，属性继承、词对象写回及韵律仍待完成，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 在研究词链中组合连续特殊实体与白名单。
  - `native_word_chain.mjs` 在白名单间隙有界插入实体并裁剪普通词；`compare:word-chain -- <目录> --entities` 对照原初始词文本和类别，五条新增完整采集覆盖表情、数字、白名单及英文混合。
  - 普通和单表情样本回归、Python25、Node131通过；标签、其他识别器及后续韵律仍待复刻，研究路径未接服务，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 建立中文普通输入特殊实体首命中的研究实现及原版参考。
  - `native_ne_detector.mjs` 在根候选选择时检查原结束边界并选择作用域；`capture:ne-reference`、`compare:ne-reference` 在隔离Wine复用原检测器，对照522组人工输入的336处首命中范围和类别，包括192组留出样本。
  - Python25、Node130通过，批量参考前后同句音频字节一致；原标签属性、连续实体和完整词链/韵律仍未完成，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 独立复刻原普通输入带零消费推进。
  - `native_ne_boundary.mjs` 实现原高代理项跨两码元、词界及ASCII空格推进；`probe:dll-ne-advance` 对照8193组人工UTF16输入，含16位位置回绕。
  - Python25、Node128通过；研究组合的330组既有原实体首命中实验一致，但完整搜索/词链仍待验证，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 修复原文本转导器的子规则掩码。
  - `native_tn_network.mjs`、`native_tn_matcher.mjs` 按原 `14c66c` 过滤无交集规则；`probe:dll-tn-detector-prefix` 的341组特殊模式前缀与DLL一致，普通模式556组前缀及候选回归一致。
  - Python25、Node127通过。另有330组实体扫描实验的14处边界差异待修复，研究代码未接服务，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 独立复刻特殊识别器的UTF16字符边界谓词。
  - `native_ne_boundary.mjs` 保留原东亚范围、标点位图和Windows控制字符行为；`probe:dll-ne-boundary` 穷举65536码元、262144项原DLL谓词结果。
  - Python25、Node125通过。特殊识别的候选过滤和搜索仍未完成，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 建立受限的初始词列表组合及原版对照。
  - `native_word_chain.mjs` 组合普通词与白名单；`capture:word-chain` 和 `compare:word-chain` 在隔离Wine与完整性握手下对照原规范化后的初始列表。三条中文样本逐词一致，表情类别按预期拒绝。
  - Python25、Node124通过；该研究未接服务，其他识别器、完整规范化和韵律仍待复刻，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 独立复刻普通分词的范围裁剪。
  - `native_word_spans.mjs` 在明确的有序非重叠输入上裁剪UTF16跨度；`probe_dll_word_spans.mjs` 和 `dll-word-spans-reference.c` 对照原 `1e59bc` 的4096组人工词链和查询范围。
  - Python25、Node122通过；四条预处理标点的中文研究样本初始词列表一致，不代表完整规范化或词链。Wine默认及Offline状态不变。

- ✅ [2026-12-05] 独立复刻原候选跨度合并原语。
  - `native_span_merge.mjs` 保留输入优先关系、重叠过滤和uint32回绕；`probe_dll_span_merge.mjs` 与 `dll-span-merge-reference.c` 对照原 `15d718` 的4096组人工输入，包含边界及无序列表。
  - Python25、Node120通过；独立输入预算明确失败，词对象和端到端前处理仍待完成，Wine默认及Offline状态不变。

- ✅ [2026-12-05] 优化研究白名单匹配的根状态查找。
  - `native_fst_whitelist.mjs` 为无根空转移的图建立多目标标签索引；重复标签及根空转移回退测试通过，本机单次5000字约65ms，优化前触发预算。
  - 739组原DLL参考、Python25及Node118通过；未改变服务或Offline状态，完整词链和韵律仍待复刻。

- ✅ [2026-12-05] 独立执行当前中文白名单FST匹配并对照原DLL。
  - `native_fst_whitelist.mjs` 实现受限资源形状检查、有界空转移及UTF16左侧最长匹配；`capture_fst_ner.mjs` 核对282208条边的全部分类及739组输入的760处跨度，含600组模型生成样本。
  - 人工重叠、表情、错误结构及预算测试、Python25和Node117通过。词对象、其他资源形状、完整文本前处理和韵律尚未完成；研究模块未接服务，Wine默认及Offline状态不变。模型和采集数据未提交。

- ✅ [2026-12-05] 独立读取本机中文白名单FST压缩状态图。
  - `native_fst_ner.mjs` 实现当前压缩分支的有界状态/转移解码，保留局部符号索引、目标及边标志；原DLL加载图的160994状态、282208边标签低位/目标/标志、根状态及尾部校验逐项一致。
  - Python25、Node115通过；符号分类高位、其他压缩分支和完整匹配仍待完成，Wine默认及Offline状态不变。原资源、捕获图和授权不提交。

- ✅ [2026-12-04] 独立解析中文白名单FST符号列表和索引。
  - `native_fst_ner.mjs` 读取无类型前缀的符号列表与一元/二元索引，验证范围并保留原特殊标记；本机6195个二元索引及符号节点与DLL逐项一致。
  - 真实属性及底层原语回归通过；Python25、Node113通过。符号重映射、状态图与匹配仍待复刻，Wine默认及Offline状态不变；原资源和符号表不提交或保存到报告。

- ✅ [2026-12-04] 独立解析真实中文白名单FST网络属性。
  - `native_fst_ner.mjs` 读取网络前导字段和属性表，显式限制单项及总节点；隔离原reader逐节点对照11项属性，包括44337项列表和实际/逻辑游标。
  - 容器头及整数/字符串/人工属性对照回归通过；Python25、Node112通过。状态图与匹配仍待复刻，Wine默认及Offline状态不变；原资源和属性内容不提交或保存到报告。

- ✅ [2026-12-04] 复刻白名单FST的嵌套属性对象。
  - `native_fst_ner.mjs`、隔离参考及测试：支持原整数、字符、符号串、列表和字节块，保留块正文不推进逻辑位置的原行为；512组嵌套对象逐节点及消费量与DLL一致。
  - 容器头、18560组整数和1024组字符串对照回归通过；Python25、Node111通过。网络图、匹配及完整韵律仍待实现，Wine默认及Offline状态不变；资源/捕获不提交。

- ✅ [2026-12-04] 复刻白名单FST位置相关的符号字符串读取。
  - `native_fst_ner.mjs` 按 `286f78` 恢复位置修正及格式19/21符号读取，边界明确拒绝；原DLL使用真实上下文和受控reader验证1024组符号及消费位置。
  - 18560组整数及容器头对照回归通过，Python25、Node110通过。符号映射、网络及匹配仍待实现，Wine默认及Offline状态不变；资源/捕获不提交。

- ✅ [2026-12-04] 独立复刻白名单FST使用的有符号变长整数。
  - `native_fst_ner.mjs` 按 `286ec8` 解码符号、续接和32位移位，限制输入长度并拒绝截断；隔离参考对照18560组值及消费长度一致。
  - Python25、Node109通过；此32位格式运算不实现Windows量化饱和。FST网络及匹配、完整韵律仍待完成，Wine默认与Offline状态不变。

- ✅ [2026-12-04] 独立解析中文白名单FST容器头。
  - `native_fst_ner.mjs` 按原 `284330` 读取大端字段、派生类型和网络偏移，并对截断、错误格式和重叠索引进行有界拒绝；探针与本机原DLL装载字段逐项一致。
  - Python25、Node108通过；网络节点/匹配仍待移植，139组匹配仅为原参考采样，Wine默认与Offline状态不变。资源、授权和报告不提交。

- ✅ [2026-12-04] 建立原中文白名单FST的隔离参考采样。
  - `dll-fst-ner-reference.c`、`capture_fst_ner.mjs` 与 `npm run capture:dll-fst-ner`：固定DLL指纹，采样139组输入、10处命中，校验UTF16跨度和重复命中；原资源与报告不提交。
  - Python25、Node106通过；当前仅采集原函数行为，独立FST匹配器及完整韵律仍待实现，Wine默认和Offline状态不变。

- ✅ [2026-12-04] 定位天气句词界差异的上游白名单路径。
  - 隔离跟踪 `1e3890/1e3cb4` 和韵律入口，确认“来到这里”进入韵律前由 `WhiteListNER` 整体词生成；原LSTM另输出“来到”“这里”。定位本机1.1MB中文FST白名单资源及 `1f0c30` 原匹配路径，匹配器尚未复刻；不对该句硬编码。
  - 仅记录设计、伪代码、任务和待办，Wine默认及Offline状态不变；资源、授权、捕获与反汇编不提交。

- ✅ [2026-12-04] 定位本机晓晓真实韵律预测器及停顿分支。
  - 隔离跟踪 `111814`、原函数 `163848` 及模型runner，确认该样本四个预测器和GRPC停顿处理器注册；能力掩码为0时位10检查返回1，实际跳过 `162b24` 预测，同次位8亦跳过。已执行的停顿前处理及词组映射继续研究，不将单次观察推广到其他配置。
  - 仅更新研究设计、伪代码、任务和待办；没有切换服务或更改Offline状态。授权、模型、运行日志、反汇编和音频均不提交。

- ✅ [2026-12-04] 为隔离Wine参考采集增加结束清单及严格校验。
  - `reference-proxy.c` 在编码器调用完成后按采集器握手原子写入运行/保存/错误计数；`capture-reference.js` 必须验证清单后才报告成功，错误文本会隐藏现有授权。
  - `reference_compare.mjs` 支持 `--require-complete`，旧参考标记完整性未验证；单句及三句实际采集的1/1和3/3次调用均验证通过，但两例音素仍差2/3处。另采集“你好。”严格比较音素及分句通过。Python25、Node106测试通过，Wine默认不变；模型、授权、捕获和音频不提交。

- ✅ [2026-12-04] 加强隔离参考的音素和分句比较。
  - `reference_compare.mjs` 及其测试检查分句边界、连续运行、单编码器会话和第十次采集上限，拒绝明确不完整或顺序不明的参考；旧采集缺结束清单，末尾静默缺失仍无法识别。
  - Python 25、Node 105 项测试通过；既有22/4/4组参考分别为17/1/2组匹配，两个长英文例参考各为一段，实验前端各为两段。未修复原版韵律，Wine默认不变；模型、授权、捕获数据和音频不提交。

- ✅ [2026-12-04] 独立移植原 TN 森林剪枝并建立直接 DLL 对照。
  - `native_tn_forest.mjs`、`dll-tn-forest-reference.c`、`probe_dll_frontend.mjs`：193组人工共享图的候选顺序/保留数量全部一致，覆盖原 CRT 同分排序、float32窗口、规模阈值及65536边界。
  - 新增4项无模型回归，Python25、Node59、HTTP/任务16共100项通过。真实森林构造和脚本尚未完成，75/556文本候选差异仍未修复；未接服务，Wine默认和CPU实验状态不变。
  - 同步design/spec/task/todo/usage。无模型、授权、捕获数据、反编译及音频入Git；Offline状态不变，未构建/发布。


- ✅ [2026-12-04] 恢复 TN 输出组/叶属性，并修复候选来源过早丢弃。
  - `native_tn_network.mjs`、新增 `dll-tn-output-reference.c`：213483次原输出组对照一致；修正Unicode空白分类，全部65536 UTF16值与原运行库一致。
  - `native_tn_matcher.mjs`保留同分及更高代价的不同来源，新增`native_tn_output.mjs`有界候选投影；原探针按共享节点ID输出，避免重复展开。候选集合差异168→75/556，前缀范围仍556/556一致；严格输出探针仍失败，未宣称原森林剪枝、脚本或完整规范化完成。
  - 新增9项普通测试，Python25、Node55、HTTP/任务16共96项通过。design/spec/task/todo/ref/usage同步；研究模块未接服务，Wine默认和CPU实验状态不变。无新增音频验收，无Offline构建/发布或状态变化；模型、授权、原资源、捕获、反编译和音频不提交。

- ✅ [2026-12-04] 按原 DLL 恢复 TN 子规则/域/字面查询，并新增实验性前缀识别器。
  - `native_tn_network.mjs`、`native_tn_matcher.mjs`、两项原 DLL 探针及人工资源测试：97904转移、126425域过滤、41329字面查询无差异，EnUS两项上下文状态明确排除；556文本前缀范围与原函数一致，含最长1024 UTF16边界。
  - Python25、Node46、HTTP/任务16，共87项普通回归通过。仅验证前缀存在性/消费长度，未验收规范化输出、同分候选、上下文选择、完整韵律及原语速；保持Wine默认和CPU实验状态。
  - design/spec/task/todo/ref/usage同步。仅组件研究代码变更，未接服务；Offline各项状态不变，未构建/发布产物。模型、授权、原资源、反编译、采集数据和音频不提交。

- ✅ [2026-12-04] 从原 DLL 移植中英文属性词典查询与英语 LTS，并接入独立 CPU 前端。
  - 新增 `native_lexicon.mjs`、`native_lts.mjs`，独立执行位哈希/Huffman、决策树/float32 候选搜索及 Wine CRT 同分排序；保留原词典音节/重音。原资源只读，不生成静态词条，不把 DLL/SDK 加入 CPU 运行时。
  - 新增隔离 `probe:dll-lexicon` / `probe:dll-lts`；5554 次词典记录与 2563 次 LTS 原函数对照完全一致。68 项普通测试通过，禁用 eSpeak 时正式资源 24 文本、50 次合成及语速/并发/长文本/断连/强杀/原客户端通过。
  - 新增 4 组英文整体音素编辑 28→8、2 组完全一致；原 22 组维持 17 组一致。另 4 组保留集仅 1 组一致，OpenAI 整体编辑多一处；原词性选择、中文 LSTM、大小写拆分、完整韵律及人工/长期验收继续待办，Wine 默认和 CPU experimental 不变。
  - design/spec/task/todo/usage、自测文档同步；servicePackage 保持 true，其他 Offline 状态不变；模型、授权、原资源、探针二进制、反编译、捕获和音频均不提交，未构建或发布 APK/签名包。

- ✅ [2026-12-04] 按原 Wine DLL 复刻晓晓第三声状态机与轻声资源读取，修复数值及词级兼容，继续保留 Wine 默认。
  - 新增 `chinese_tone.mjs`、`language_resources.mjs`、隔离 DLL 探针和参考差分脚本；CPU 运行不加载 DLL/SDK，授权和模型/词典/捕获/音频不入 Git。10,354 组函数输入与原 DLL 一致，68 组资源词对忽略词界后的音素/声调一致，修复轻声必须晚于第三声的顺序。
  - 修复程度副词/数词/量词、A不A、常用英文整句读法；英文数值改按 Wine 晓晓中文读法，新增分数、横杠编号、温度、货币和常见单位。同一 22 组整段音素完全匹配由 8 提高到 17，仍有词典和韵律差异，未宣称完整复刻。
  - Python 25、Node 20、HTTP/故障 10、任务 6 项通过；22 文本、48 次实际合成及语速、并发、长文本、断连/强杀恢复和原 AASC 客户端通过。辅助 ASR 仍有混合英文/café 误识别，人工质量和长期稳定性继续待验收。
  - design/spec/task/todo/usage 与自测文档同步；servicePackage 保持 true，其他 Offline 状态不变，不构建 APK或发布包。

- ✅ [2026-12-04] 晓晓支持通用英文前处理，补充中文韵律及长句分段。
  - `english_frontend.mjs` 有界异步 IPA 转换、重音/音节、卷舌与音节辅音；stdin 结束换行防止漏读尾字母/小数。`prosody.mjs` 增加重复动词轻声、按位数字读法及词组/弱标点分块，修复重复标点和省略号。
  - Python 25、前处理 10 项通过，15 组真实模型文本及英文并发通过；4 组韵律参考有 2 组完全一致，另外 2 组仍有第三声/词界差异，不记完整微软韵律等价。
  - 用户确认只需晓晓，其他音色扩展取消。eSpeak 只作为发音前端，实际音频仍由独立 CPU 模型生成，Wine/微软 Linux SDK 不参与运行时。

- ✅ [2026-12-04] 实现有限文本的独立 CPU 常驻合成，并通过兼容服务接入 AASC 实验入口。
  - 新增 `text_normalizer.mjs`、`text_frontend.mjs`、中文/英文音素映射、`cpu_worker.py` 与 CPU 专用依赖清单，支持常用数值、日期、时间、标点及 11 个参考核对英文词。修正 che/cui/guai/rang，移除未可靠核对的 kei；数词与“语速”边界修正，长文本保留完整英文词分块。
  - 语速在波形后以 FFmpeg atempo 处理，正弦自测确认时长和音高；Python 25、Node 前处理 7 项通过。正式模型经 HTTP 合成中文、数值、混合词、多音字及 380 字长文本，独立 ASR 检查记录在主任务。
  - 同机同 HTTP 范围 CPU 两段稳态中位 262.8/245.8ms，Wine 648.6/634.1ms，各预热一次后测三次；CPU 可见进程树峰值约 225.8MiB，Wine 217.8MiB，不能据此声称内存更省。
  - Wine 仅用于隔离参考；运行时授权只取环境。任意英文、多音色、完整韵律、极限语速听感与长期验收仍未完成，Wine 保留默认，Windows 饱和乘加暂不实现。

- ✅ [2026-12-04] 独立 CPU 声学实验支持音素编号输入与自动分段。
  - 新增 `cpu_engine.py`、音素及分段测试，补充流状态重置；四组捕获音素可在同一进程重复合成，其中两组 WAV 与原捕获分段路径逐字节一致，22 项自测及 Vulkan 回归通过。文本前处理和生产接入仍未完成。

- ✅ [2026-12-04] 增加正式封装模型的独立内存加载与 CPU 实验入口。
  - 新增 `model_loader.py` 和边界测试，`cpu-stream.py` 可通过模型目录与环境变量授权加载模型；三个本机模型还原后与 Wine 捕获数据逐字节一致，两段 WAV 与原捕获模型路径生成结果逐字节一致，20 项自测通过。任意文本前处理和 AASC 服务接入仍在研究。

- ✅ [2026-12-04] 增加独立 Vulkan/CPU 混合语音生成和 CPU 同口径对照。
  - 新增 `vulkan_backend.py`、`vulkan_stream.py`、`tests/test_vulkan_backend.py`，调整解码器、卷积会话注入及 npm 命令；两个样本 GPU/CPU 波形最大误差为 8.58e-6 / 1.94e-6，各阶段均有实际 GPU 节点；17 项自测与 Wine 解码器参考对照通过。
  - Intel HD Graphics 610 上 GPU 中位数 624 / 530 毫秒、CPU 257 / 247 毫秒；不支持节点与流式辅助操作回退 CPU，当前硬件未加速。
  - 无 Vulkan 驱动模拟测试正确识别纯 CPU 回退并拒绝生成 WAV；恢复驱动后的完整链路复测通过。

- ✅ [2026-12-04] 测量 Wine worker 与 Android 独立测试 APK 的相同中文合成耗时。
  - Wine 在 Celeron 3865U 上首段首次 1554 毫秒、后续 648–679 毫秒；Android 9 的 SM-N9500 首次 0.58 秒、后续 0.30–0.31 秒。计时范围和硬件不同，第二段及详细限制记录在设计、伪代码文档中。

- ✅ [2026-12-04] 测量独立 CPU 的模型推理耗时，暂不实施 Wine 饱和兼容。
  - Intel Celeron 3865U 单线程配置下，两段 2.79 秒和 2.21 秒捕获音频各运行三次，推理分别耗时 259.6–269.9 毫秒和 205.3–207.7 毫秒；计时范围及限制见设计和伪代码文档。

- ✅ [2026-12-04] 检查 Android ARM64 的量化运算与 Wine 差异。
  - 在 Android 9 设备上使用 Android SDK 自带的 ONNX Runtime 1.23.2 运行同一模型及输入；受控矩阵结果与独立 CPU 一致，和 Wine 有 1 项相差 567，完整编码器时长预测一致、浮点输出最大绝对差 0.018173456。未进行 Android 应用端到端音频验证。

- ✅ [2026-12-04] 定位独立 CPU 与 Wine 的首个量化 LSTM 差异。
  - 微软专用 DLL 与官方 Windows ONNX Runtime 1.15.1 的编码器输出一致；受控循环矩阵样例显示 Windows 对相邻乘积之和进行 16 位饱和，独立 CPU 计算未饱和，整数结果相差 567。兼容实现和完整样本验证仍待进行。

- ✅ [2026-12-03] 通过 Wine 原始 DLL 的单算子图反推流式算子并实现独立 CPU 研究版本。
  - 文件：`operator-probe.c`、`operator-probe.py`、`streaming_ops.py`、`streaming_decoder.py`、`decoder-compare.py`、`cpu-stream.py`、对应自测和文档。
  - 验证：14 个一维算子场景与微软 DLL 一致；单元测试 15/15 通过；两个文本的独立流式解码器按参考和自传递状态逐段通过 1e-4 容差。参考编码器输入的后半链路原始波形均通过 1e-4 容差。
  - 限制：独立 CPU 编码器在首个双向量化 LSTM 之后仍有差异，尚不支持任意文本前处理；研究实现保留历史、重复计算，不适合作为生产版本。

- ✅ [2026-12-03] 增加 Wine 版模型的独立 CPU 试跑和逐级参考对照。
  - 文件：`reference-proxy.c`、`capture-reference.js`、`cpu-replay.py`、`tests/test_cpu_replay.py`、依赖、npm 命令及相关设计、伪代码和任务文档。
  - 验证：隔离参考采集生成 3 个模型和 97 个张量；CPU 输出 66900 采样点，SenseVoice 对实验和参考音频均识别出固定测试文本；自测 7/7 通过。
  - 限制：编码器与解码器仍有数值差异，完整波形未通过容差、存在截幅，不支持任意文本；退出码 2 明确报告不等价。

- ✅ [2026-12-03] 新增独立编码器 GPU 对比测试。
  - 文件：`benchmark.py`、`tests/test_benchmark.py`、`package.json`、`requirements.txt`、README 及 design/spec/task。
  - 验证：真实输入在 Intel HD Graphics 610 / Mesa 上通过 WebGPU/Vulkan 运行，CPU 和 GPU 输出最大绝对误差为 0；预热与 3 次重复的 profiling 共记录 GPU 节点事件 656 次、CPU 节点事件 176 次。最近一次 3 次热态中位数分别为 CPU 13.498 ms、GPU 75.460 ms，仅代表当时负载。
  - 限制：解码器和声码器的自定义流式算子及完整 TTS 未完成。

### 原前端分词与音节化

- ✅ [2026-12-04] 复刻原中文浮点 LSTM 分词和英文音节化，并将原音节化接入 CPU 英语 LTS。
  - 新增 `native_wordbreaker.mjs`、`native_syllables.mjs`、两项隔离 C 探针、`probe_dll_frontend.mjs` 与 7 项人工资源测试。分词 800 标签/词列表及 65536 字符分类、音节化 2575 序列完全匹配原函数。
  - 分词尚未接入服务；直接词界映射会回退，已撤回试接。原上下文、规范化、韵律组词和语速仍待复刻；局部 Sonic 等价未通过真实变速 WAV 对照，保留既有 FFmpeg。
  - 75 项普通测试及正式资源 24 文本/50 次合成、语速/并发/长文本/断连/强杀/原客户端通过。既有整段差分维持 17/22、1/4、2/4；Wine 默认、CPU experimental 保留。

### 独立 CPU 文本规范化研究

- ✅ [2026-12-04] 通过原 x64 调用指令确认 TN 内存初始化入口为 0x14fde0；继续网络布局和匹配器调查，尚未改变服务行为。

- ✅ [2026-12-04] 新增独立 TN 原网络解析和原起始字符预筛；尚未接入 CPU 服务。
  - `native_tn_network.mjs`、`dll-tn-network-reference.c`、`probe_dll_frontend.mjs`、`tests/test_native_tn_network.mjs`；新增 `npm run probe:dll-tn-network`。
  - 两种语言22张表/池摘要和738322次预筛对照一致；Python25、Node39及HTTP/任务16项，共80项通过。完整规范化、上下文候选、韵律及语速仍未完成，不宣称生产可替代。

### 原 DLL 前端森林与词性规则

- ✅ [2026-12-04] 独立恢复真实 TN 候选森林构造、共享引用、来源次序、剪枝及输出图压平/重排，修复此前 75 个候选集合差异。
  - `native_tn_builder.mjs`、`native_tn_matcher.mjs`、`native_tn_network.mjs`、隔离 `dll-tn-prefix-reference.c`、`probe_dll_frontend.mjs` 及人工测试。556 例原森林/候选对照零差异，454 个命中样本首结果文本一致；字段级输出图包括规则、属性、跨度、标志和共享关系。
  - 扩大英文190例，修正原InputTape字母边界和80041003溢出收尾，190例零差异。仅恢复语法代价收尾，不涉及用户排除的量化乘加饱和。
- ✅ [2026-12-04] 新增独立 POS 规则资源读取和上下文/词法转换研究模块。
  - `native_pos_rules.mjs`、`dll-pos-reference.c`、人工夹具和测试；上下文1487例、词法830例与原22a0a0/229b18零差异，覆盖全部30类上下文操作及本机ZhCN407/EnUS3条词法资源实际使用的12类操作。
  - 首轮词法发现7个空字符串差异，已按原CRT搜索行为修复并保留回归。原资源、捕获、音频和DLL反编译文件仅留本机忽略目录。
  - 这些模块尚未接入服务。完整词性候选、属性依赖、英文RNN、韵律和真实语速仍未完成；Wine默认及CPU experimental不变，不发布Offline包、不改变已有产物状态。

  - 最新自测：Python25、Node71、HTTP10、AASC任务6，共112项通过；正式stages556例再验收零差异（含首结果），英文190例及CRT65536字符零差异。尚未重跑整段音素/实际音频质量门槛，沿用既有17/22、1/4、2/4作为未通过证据。

- ✅ [2026-12-04] 从原压缩词典独立恢复词性层级，并串联规则式词性标注管线。
  - `native_pos_definitions.mjs`、`dll-pos-definitions-reference.c`、测试及两个npm隔离探针；全部262个属性的名称/父链基础映射通过，原229940入口1584例逐词tag/kind通过。
  - 保留固定标签、默认分类、上下文开关及首变体回填；hasBase表示父链存在基础词性，不能误作当前ID本身为基础词性。未知词典候选构造和英文RNN仍未接入；不改变生产路径。
  - 本阶段独立项目Python25、Node76共101项通过；既有HTTP/任务16项保持上阶段通过记录，服务代码未变。

- ✅ [2026-12-04] 恢复压缩词典属性组及同语言POS候选准备。
  - `native_lexicon.mjs` 的1基属性组查询、`native_pos_definitions.mjs` 的最大有效属性/保序去重/unknown过滤；与原1ef984对照1071例通过，其中中文194、英文330个实际词典命中，其余验证未登录词。
  - Python25、Node78、HTTP10、任务6，共119项通过。跨语言映射、英文RNN和词性到最终发音选择仍待恢复；这些候选API尚未被服务调用，现有服务输出路径不变。

- ✅ [2026-12-04] 还原词典发音分组和精确属性候选选择。
  - native_lexicon.mjs、dll-pos-definitions-reference.c、probe_dll_frontend.mjs与测试；重复kind2保留同音素独立候选，不合并其属性。原175020逐属性选择及候选结构1071词例零差异。
  - Python25、Node79共104项通过；本次新增方法不被服务调用，保持Wine默认和CPU实验状态，完整前端验收仍未完成。

- ✅ [2026-12-04] 增加同语言普通词的候选→规则式词性→发音选择组合。
  - native_pos_definitions.mjs新增analyzeNativePosWords；隔离原函数链564序列8545词对照零差异，含歧义、未知词与256词序列；Python25、Node80共105项通过。
  - 该入口未接入服务；英文RNN、跨语言、固定读音和整句韵律仍在复刻，现有质量门槛不变。

- ✅ [2026-12-04] 独立恢复英文RNN词性模型并串联候选发音选择。
  - native_vocab_trie.mjs、native_rnn_pos.mjs、dll-rnn-pos-reference.c、native_pos_definitions.mjs及隔离探针；41603词序/编号、65536码元小写、279序列4253词标签与原始得分通过；原22b0a0组合284序列通过。
  - 原指数函数采用double高位近似，修复使用标准exp引起的12组差异；不涉及16位量化饱和。参考音素结果按CoTaskMemFree释放，1071词例复验通过。
  - Python25、Node84共109项通过，规则词性1584例回归通过。仍未接回完整服务前端，保持Wine默认和CPU experimental，不发布产物。

补充兼容验证：HTTP10项和AASC内置任务6项通过，本阶段合计125项普通自测通过；未进行新一轮整句音频质量验收，不能替代生产门槛。

### 独立CPU前端

- ✅ [2026-12-04] 复刻原224a40一/不上下文变调及0665c4大小写分类。
  - chinese_tone.mjs、dll-yi-bu-reference.c、probe_dll_tones.mjs；7774组原函数对照、65536字符分类零差异；服务仍为实验路径，未完成整句验收。
  - Python25与Node86项自测通过；第三声10354例回归零差异。

### 独立CPU前端

- ✅ [2026-12-04] 复刻中文多音字浮点RNN核心、辅助特征与原候选概率门槛。
  - native_rnn_pos.mjs、native_polyphony_rnn.mjs及隔离探针：269序列数值对照、900候选选择零差异，英文279序列回归通过；Python25+Node89项自测通过。
  - 仍需CRF与上游词对象链；保持Wine默认，未宣称完整韵律或生产替代完成。

### 独立CPU前端

- ✅ [2026-12-04] 实现原CRF资源解析、有界Trie查询和float32局部评分。
  - native_crf.mjs、native_vocab_trie.mjs、dll-crf-reference.c：100模型、12800组局部评分对照零差异；Python25+Node92项回归通过（上下文提取新增测试另行执行中）。
  - 上下文提取和完整解码仍在开发；不代表任意文本或完整韵律验收，Wine默认保留。

- ✅ [2026-12-04] 恢复原CRF上下文与中英词对象等长大写属性。
  - native_crf_context.mjs、native_case.mjs及隔离参考：167序列、11952模板索引零差异；1114111个非NUL大小写输入零差异；Python25+Node95项回归通过。
  - 大小写属性不等于缩写和专名处理完成；CRF候选写回、完整韵律与整句验收继续进行。

- ✅ [2026-12-04] 恢复原单词CRF解码、整词链边界及中文RNN输入展开。
  - native_crf_decode.mjs、native_crf_context.mjs、native_polyphony_rnn.mjs：100模型/12800组标签与概率对照零差异；167上下文序列、64候选门槛、182 RNN输入组及65535字符通过。
  - 修正此前只给current/current边界的参考假设；原19d210实际沿整词链确定边界，已用12823c端到端单词解码验证。
  - 原音素转换与scope回填、完整韵律及服务整句验收仍未完成，Wine默认保持。
  - 本轮普通回归：Python25项、Node98项全部通过。

### 独立CPU前端

- ✅ [2026-12-04] 恢复原语言音素名称转换、CRF词发音写回和通用作用域门槛。
  - native_phone_converter.mjs、native_crf_decode.mjs及隔离参考：1178项音素转换、3345项真实词写回、64项通用作用域及167组局部组合对照零差异；Python25+Node102回归通过。
  - 专属词模型查询和整句规范化、韵律、实际合成验收继续进行；Wine仍为默认。

- ✅ [2026-12-04] 复测实验CPU服务的正式模型合成和故障恢复。
  - 50次合成、并发、长文本、断连/worker崩溃恢复及AASC客户端通过；现有模拟HTTP10项和任务6项通过。
  - 双短句单worker热请求CPU 251–331ms，Wine 663–752ms；第二句音频长度不同，不能据此切换Wine默认。报告和音频仅保留本机忽略目录。

### 原 DLL 分词后处理研究

- ✅ [2026-12-05] 增加 `POSTWORDBREAKER` 授权资源的有界读取、精确键查询与原对象逐排名比较。
  - `native_post_wordbreaker.mjs`、`post-wordbreaker-trace-hook.c`、`post_wordbreaker_trace.mjs`、`compare_post_wordbreaker.mjs` 和人工负例测试；原对象108578项一致，Python25、Node140通过。模板、词链改写及完整韵律继续研究，Wine默认不变。
- ✅ [2026-12-05] 增加原后分词最长前缀及逐调用隔离追踪。
  - `post-wordbreaker-match-hook.c`、`post_wordbreaker_match.mjs`、`compare_post_wordbreaker_match.mjs`；三句14次调用中3次原选中精确规则一致、1次词中前缀，另外11次待验证。相同参考音频哈希、规范化追踪回归及Python25、Node141通过。
- ✅ [2026-12-05] 增加独立单星模板Trie匹配及原函数批量比较。
  - `native_post_wordbreaker.mjs`、`post-template-probe-hook.c`、`post_template_samples.mjs`、`post_template_reference.mjs`、`compare_post_template.mjs`；155模板/11701组、11360命中和11022捕获与原DLL一致，同句音频哈希及Python25、Node143通过。启动枚举约8.4秒；多星、输入星号和词链上下文仍待处理。
- ✅ [2026-12-05] 优化压缩Trie顺序遍历，减少后分词模板准备时间。
  - `native_vocab_trie.mjs`、`native_post_wordbreaker.mjs`；108578项排名与旧查询全部一致，重采11701组原模板参考通过，三次准备157/86/64毫秒；Python25、Node143通过。
- ✅ [2026-12-05] 恢复单星模板对输入星号的捕获行为。
  - `native_post_wordbreaker.mjs`、`post_template_samples.mjs`、`post_template_reference.mjs`；18384组正式隔离对照和11697组探索样本与原DLL一致，Python25、Node143通过；多星资源与词链改写仍待验证。
- ✅ [2026-12-05] 增加原后分词词对象检查的研究实现及隔离组合探针。
  - `native_post_validation.mjs`、`post-validation-probe-hook.c`、`post_validation_samples.mjs`、`post_validation_reference.mjs`、`compare_post_validation.mjs`；4864组合与原一致，105通过，UTF16、位置回绕及参考音频哈希验证通过；Python25、Node145通过。
- ✅ [2026-12-05] 增加原后分词候选匹配组合及隔离批量验证。
  - `native_post_rule.mjs`、`post-rule-probe-hook.c`、`post_rule_samples.mjs`、`post_rule_reference.mjs`、`compare_post_rule.mjs`；3185组/462命中/351捕获与原一致，11句70调用探索一致，同句音频哈希及Python25、Node148通过。
- ✅ [2026-12-05] 增加研究性后分词词链替换及原对象前后追踪。
  - `native_post_rewrite.mjs`、`post-rewrite-trace-hook.c`、`post_rewrite_sample.mjs`、`post_rewrite_reference.mjs`、`compare_post_rewrite.mjs`；18真实句与16组合成词链探索一致（含16多词输出和8通配），正式三例、普通音频哈希及Python25、Node151通过。其他词字段及整句前端仍待验证。
- ✅ [2026-12-05] 串联独立初始词、来源跨度和后分词词链，并增加同次双追踪。
  - `native_word_chain.mjs`、`native_post_origin.mjs`、`native_post_pipeline.mjs`、`post-origin-trace-hook.c`、`post_origin_reference.mjs`、`compare_word_pipeline.mjs`；8句54初始词和改写前后六字段一致，普通音频哈希及Python25、Node154通过。前置转换、其他识别器及韵律继续待办。
- ✅ [2026-12-05] 串联实体规范化至韵律入口词文本，增加同次四路隔离追踪。
  - `native_post_pipeline.mjs`、`post-prosody-trace-hook.c`、`post_prosody_reference.mjs`、`compare_prosody_pipeline.mjs`；8句10次规范化和63词一致，零调用及既有采集回归、普通音频哈希、Python25、Node156通过。原输入转换及实际韵律仍未完成。
- ✅ [2026-12-05] 恢复原普通输入前置字符映射并连接至韵律入口文本。
  - `native_input_prepare.mjs`、`input-prepare-probe-hook.c`、`input_prepare_reference.mjs`、`input-raw-trace-hook.c`、`input_raw_reference.mjs` 及比较工具；65535码元/6118人工文本、五路9句9次规范化及71词一致，普通音频哈希和Python25、Node159通过。XML变形、多段和实际韵律仍未覆盖。

### 独立 CPU 语音合成研究

- ✅ [2026-12-05] 建立同次请求到引号范围的受限对照：`capture-reference.js`、`compare_raw_quote_pipeline.mjs`、`native_quote_text.mjs` 和测试连接输入映射、词链、规范化与范围构造；13次参考、2个范围、同句音频哈希及 Python 25 / Node 189 项通过。弯引号转换、特殊词及完整音素/韵律仍待实现，Wine 默认不变。

- ✅ [2026-12-05] 复刻普通词构造的原文本变换：`native_word_text.mjs`、`native_post_origin.mjs` 和隔离探针对应原52组组合字符、连字、软连字符及引号，66003组人工原函数样本与六条真实请求（5个范围）一致，音频哈希一致。句首特殊空白、数字/属性构造和完整韵律仍待研究，Wine 默认保留。
  - Python 25 项、Node 192 项回归通过；新增参考完整性负例。

- ✅ [2026-12-05] 扩展句首标点的受限词链参考：`post_prosody_reference.mjs`、`native_quote_text.mjs` 和对照测试可在原参考提供空白节点位置时核验跨阶段词与范围；六条参考、四个范围、同句音频哈希及 Python 25 / Node 193 项通过。原节点生成、纯标点拆段和完整韵律继续研究，Wine 默认不变。

- ✅ [2026-12-05] 建立首静音受限投影及范围连接：`native_initial_silence.mjs`、`initial-silence-trace-hook.c` 和对照工具从原入口词字段、配置计算首节点，并在隔离进程验证后续词对象身份；九条自然参考57词/四范围、五条配置关闭扰动21词、音频哈希及 Python 25 / Node 196 项通过。真实词字段、配置和其他静音调用仍待独立恢复，Wine 默认保留。

- ✅ [2026-12-05] 补齐受限首静音特殊标志零时长分支：`native_initial_silence.mjs`、隔离采集和比较工具记录扰动模式及原时长，四条英文人工扰动19词一致，后续调用确认配置恢复；四条自然参考、配置关闭回归、音频哈希及 Python 25 / Node 196 项通过。完整词字段和韵律仍待恢复，Wine 默认不变。

- ✅ [2026-12-05] 恢复词类别资源的一级键查找：`native_kind_table.mjs` 和隔离探针对照中文47键143例、英文人工视图13键41例；音频哈希及 Python 25 / Node 200 项通过。英文资源只在隔离内存使用，上下文谓词和最终类别仍待复刻，Wine 默认不变。

- ✅ [2026-12-05] 恢复受限词类别谓词：`native_kind_predicate.mjs` 和隔离原函数探针对照八种字符串运算及数字相等，共207393组人工ASCII/数字输入一致；同句音频哈希及 Python 25 / Node 204 项通过。非ASCII大小写、上下文属性和最终词类别仍待复刻，Wine 默认不变。

- ✅ [2026-12-05] 复刻受控属性下的词类别候选规则排序和结果：`native_kind_table.mjs`、规则参考及测试覆盖中文285例、英文人工资源81例；扩展谓词220757组一致、2380组非ASCII大小写明确拒绝，同句音频哈希及 Python 25 / Node 206 项通过。真实上下文与类别写回仍待复刻，Wine 默认不变。

- ✅ [2026-12-05] 接通受限真实词类别对照：`native_kind_context.mjs`、`native_kind_current.mjs` 和隔离追踪在13输入78调用中重建156个直接邻词属性及当前类别，三类自然音频哈希和 Python 25 / Node 209 项通过。其他属性仍来自原参考，前词联动及完整韵律待复刻，Wine 默认保留。

- ✅ [2026-12-05] 恢复邻词性名称属性：`native_kind_context.mjs` 与隔离追踪根据原词性编号和本地定义生成前后词性名称，13输入78调用中156个名称与原一致，音频哈希及 Python 25 / Node 210 项通过。一次批量采集异常退出后重采通过、原因待查；词性编号和其他上下文仍来自原参考，Wine 默认不变。

- ✅ [2026-12-05] 恢复类别邻词来源边界属性：`native_kind_boundary.mjs`、隔离探针及真实词追踪对照原函数1603个人工样本和156个真实边界（12非零），三类音频哈希及 Python 25 / Node 213 项通过。来源字段和其他上下文仍来自原对象，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限类别句段属性：`native_kind_segment.mjs` 和隔离探针比对原起点252105组人工词链，并在13输入78调用中重建156个真实词数/文本属性；自然音频哈希及 Python 25 / Node 216 项通过。真实样本未含词组，词字段和其余上下文仍来自原参考，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限类别句段词/词性串：`native_kind_segment.mjs` 根据原词状态与本地词性定义重建属性18，13输入78调用与原一致并通过类别回归，Python 25 / Node 217 项通过。词编号和状态仍来自原对象，Wine 默认不变。

- ✅ [2026-12-05] 恢复受限类别句段起点文本及词性：`native_kind_segment.mjs` 等在13输入78调用中对照156项属性一致，缺失编号明确拒绝，Python 25 / Node 218 项通过。词状态和编号仍来自原对象，Wine 默认不变。

- ✅ [2026-12-05] 恢复受限前词选择上下文：`native_kind_prior.mjs`、隔离探针和追踪对照两个原函数38880组人工词链，以及13输入78调用312个真实属性；三类音频哈希及 Python 25 / Node 221 项通过。辅助跳过标志和词字段仍来自原对象，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限词辅助跳过判定：`native_kind_visibility.mjs`、原函数人工探针与真实追踪对照90组受控输入及13输入78调用的510个词快照，前词属性、三类音频哈希和 Python 25 / Node 223 项通过。非空来源仅人工覆盖，入口仍来自原对象，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限当前词及句段后续词属性：`native_kind_following.mjs`、人工原函数探针及追踪对照116640组人工词链和13输入78调用312属性，音频哈希及 Python 25 / Node 225 项通过。真实样本未选中后续词，原词字段和词组仍待恢复，Wine 默认不变；补齐辅助标志对照 npm 脚本。

- ✅ [2026-12-05] 恢复二级邻词上下文并明确原规则末槽：`native_kind_context.mjs`、`native_kind_current.mjs` 和追踪工具在13输入78调用中对照156属性（100非空），原分类器资源末项常量 W 回归、三类音频哈希及 Python 25 / Node 227 项通过。词链和前词写回仍待恢复，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限分类词链联动：`native_kind_current.mjs`、隔离人工对象与前后词快照对照中文1536组、13输入78调用510词快照（含22次前词变化）；三类音频哈希、原规则回归和 Python 25 / Node 229 项通过。英文人工资源和其他当前类别未覆盖，上游词链待独立生成，Wine 默认保留。

- ✅ [2026-12-05] 扩展分类写回受控覆盖：`native_kind_current.mjs` 和隔离探针支持当前类别4，中文2304组、英文隔离资源672组、真实中文78调用、音频哈希及 Python 25 / Node 229 项通过。真实英文资源和类别4调用仍待覆盖，Wine 默认保留。

- ✅ [2026-12-05] 接通受限连续词链分类：`native_kind_sentence.mjs` 和追踪比较器从原拆段初态独立生成上下文并反馈前词写回；17输入24链193调用、1995词状态和4053上下文属性一致，Python 25 / Node 230 项通过。原拆段及词字段仍由参考提供，词组和非空来源未覆盖，Wine 默认保留。

- ✅ [2026-12-05] 建立受限中文请求到类别分类的同次对照：`native_kind_request.mjs`、隔离组合追踪及比较器独立生成输入、分词、词性和连续分类，6句39词及819属性一致；白名单实体和多段明确拒绝，三类音频哈希及 Python 25 / Node 230 项通过。来源偏移仍取原参考，完整前端未完成，Wine 默认保留。

- ✅ [2026-12-05] 扩展受限请求链路的实体属性：`native_kind_request.mjs` 仅接收未命中或原样输出的唯一实体，9句55词1155类别属性及双实体音频哈希一致，Python 25 / Node 231 项通过。文本变化、拆词、多段与独立偏移仍待恢复，Wine 默认保留。

- ✅ [2026-12-05] 恢复原工作者SSML来源起点：`native_worker_ssml.mjs` 和请求链路按实际音色全名、语速与XML转义计算UTF-16偏移；五种语速、ASCII引号及14参考86词1806属性一致，Python 25 / Node 232 项通过。其他模板和多段仍待验证，Wine 默认保留。

- ✅ [2026-12-05] 接通原拆段下的受限多段分类：`native_kind_request.mjs`、SSML段位置与参考读取器支持逐段处理及无哨兵纯标点；19输入26段130词2730属性、音频哈希和 Python 25 / Node 233 项通过。拆段边界仍由原参考提供，Wine 默认保留。

- ✅ [2026-12-05] 恢复句子扫描空白谓词：`native_sentence_space.mjs` 与无模型隔离探针对原DLL全部65536个UTF-16码元一致，Python 25 / Node 234 项通过。词元及句界状态机仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限句子切分外层：`native_sentence_break.mjs` 和隔离人工对象对照1895组短文本及499码元边界，音频哈希、现有多段链路和 Python 25 / Node 236 项通过。内部扫描字段仍来自原参考，500码元分支和独立拆段待复刻，Wine 默认保留。

- ✅ [2026-12-05] 建立原句子词元隔离追踪：`sentence-break-probe-hook.c` 和 `sentence_token_reference.mjs` 校验1895样本6162事件，重复采集、音频哈希、短句外层回归及 Python 25 / Node 237 项通过。词元和句界状态机仍未独立实现，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限句子末尾词元：`native_sentence_token.mjs` 和隔离探针对原函数44组、追踪适用2054事件一致，4108事件明确未覆盖；Python 25 / Node 238 项通过。完整词元与句界状态机仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限常用汉字单字词元：`native_sentence_token.mjs` 与原语言配置逐个对照U+4E00..U+9FA5共20902字；扩展追踪64787事件一致、4081未覆盖，音频哈希及 Python 25 / Node 238 项通过。多字、上下文及完整句界仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限ASCII表情词元：`native_sentence_emoticon.mjs`、词元组合及隔离探针对原函数159407组一致，短句追踪64811事件一致、4096未覆盖，音频哈希及 Python 25 / Node 239 项通过。非ASCII、混合上下文和完整句界仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 扩展常用汉字与ASCII混合表情识别：`native_sentence_emoticon.mjs`、词元组合及隔离探针对20902汉字属性、347525组合和3个混合词元事件一致；追踪64815项一致、4110未覆盖，音频哈希及 Python 25 / Node 239 项通过。其他字符和完整句界仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 扩展表情周围的指定中文标点：`native_sentence_emoticon.mjs` 和隔离探针核对25标点属性、452535组合及3个标点上下文词元事件；64824事件一致、4118未覆盖，音频哈希及 Python 25 / Node 239 项通过。其他Unicode及完整句界仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 扩展表情上下文的全角字母数字：`native_sentence_emoticon.mjs` 和隔离探针核对62码元属性及453031组合，64831词元事件一致、4127未覆盖；音频哈希及 Python 25 / Node 239 项通过。其他Unicode及完整句界仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限句子特殊词表匹配：`native_sentence_special.mjs` 和隔离原函数探针对309712组人工ASCII词表、二分候选、边界和括号扩展一致，Python 25 / Node 240 项通过。实际语言资源词表及完整句界仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 接通中文句子特殊词资源的受限读取和匹配：`native_sentence_special_resource.mjs` 与隔离探针核对原对象99/4项摘要及485个ASCII查询，10项非ASCII未覆盖；人工309712组、音频哈希和重跑 Python 25 / Node 242 项通过。首次全量4项英文前处理3秒超时，负载恢复后重跑通过，稳定性继续调查；Wine 默认保留。

- ✅ [2026-12-05] 连接受限特殊词词元入口：`native_sentence_token.mjs` 和隔离参考核对实际中文资源 244 项词元，251 项未覆盖；短句及词元追踪、音频哈希和重跑 Python 25 / Node 244 项通过。首次全量测试再次出现一次英文前处理 3 秒超时，单测与全量重跑通过，稳定性仍待调查；Wine 默认保留。

- ✅ [2026-12-05] 恢复受限单/双 ASCII 字母数字词元：`native_sentence_token.mjs` 和人工参考逐项核对 3906 种组合，26726 短句和 73559 个适用词元事件一致，4085 项仍未覆盖；Python 25 / Node 245 项通过，Wine 默认保留。

- ✅ [2026-12-05] 扩展受限长字母数字词元：`native_sentence_token.mjs` 要求提供语言词表并排除特殊词命中，隔离对照覆盖 2994 种长度模式和全部 238328 个三字符组合；29720 短句、81139 个适用事件及 Python 25 / Node 246 项通过，4076 事件仍未覆盖，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限 ASCII 首词空白边界：`native_sentence_token.mjs` 排除语言特殊词后在空格、制表符和换行前停止；11532 组双字符上下文及 41252 短句对照通过，109707 事件一致、18004 项未覆盖，Python 25 / Node 247 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限 ASCII 空白词元：`native_sentence_token.mjs` 合并空格/制表符并保留换行边界，41324 短句的 119323 个事件与原版一致、8712 项未覆盖；Python 25 / Node 248 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限空白后的 ASCII 词元：`native_sentence_token.mjs` 校验实际语言词表后支持非零光标，7688 个后词上下文及 49012 短句对照通过，177839 事件一致、4008 项未覆盖；Python 25 / Node 249 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限常用汉字连续词元：`native_sentence_token.mjs` 校验语言词表并排除特殊词前缀，83608 双字符、2994 长串模式和 73412 短句对照通过，226726 事件一致、3927 项未覆盖；Python 25 / Node 250 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限汉字词元末尾标点/空白边界：`native_sentence_token.mjs` 保守排除特殊词前缀，188118 逐字、17928 长串探针及 97914 短句对照通过，298745 事件一致、5446 项未覆盖；Python 25 / Node 251 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限汉字句中首词边界：`native_sentence_token.mjs` 在核对特殊词表后支持指定边界及后文，英文句点接数字继续拒绝；100626 短句、302853 适用事件及 Python 25 / Node 251 项通过，12110 项未覆盖，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限句中中文终止标点：`native_sentence_token.mjs` 校验语言特殊词表后输出句号、全角感叹号和全角问号词元；100626 短句中 304552 事件一致、10411 项未覆盖，Python 25 / Node 252 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限独立单普通词句界：`native_sentence_break.mjs` 从词元及 EOF 自行生成原扫描偏移和标志，`compare_sentence_break_independent.mjs` 对照 52259 项一致、48367 项未覆盖；Python 25 / Node 253 项通过，Wine 默认保留。

- ✅ [2026-12-05] 扩展受限 ASCII 多词独立句界：`native_sentence_break.mjs` 独立推进普通词、空白和 EOF，63795 样本（含 11536 多词）与原版一致、36831 项未覆盖；Python 25 / Node 254 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限中文空白及后词：`native_sentence_token.mjs` 支持常用汉字上下文和非零光标，20902 后词及 121533 短句对照通过，431891 事件一致、8516 项未覆盖；Python 25 / Node 255 项通过，Wine 默认保留。

- ✅ [2026-12-05] 扩展受限中文双词独立句界：`native_sentence_break.mjs` 从独立词元生成偏移与标志，85154 样本（含 21359 中文双词）与原版一致、36379 项未覆盖；Python 25 / Node 256 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限中文终止标点独立扫描：`native_sentence_token.mjs` 预读后词，`native_sentence_break.mjs` 独立生成终止偏移及标志；22662 终止样本、107816 独立句界和 498081 词元事件与原版一致，Python 25 / Node 258 项通过；其他句型未覆盖，Wine 默认保留。

- ✅ [2026-12-05] 将受限独立中文拆段接入类别词链研究：`native_kind_request.mjs` 独立生成段落和源偏移，`compare_kind_raw_pipeline.mjs --independent` 对照 4 次请求、7 段、11 词和 231 属性（语速 -10/0/10）一致；Python 25 / Node 259 项通过，仍未覆盖完整合成，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限中文句末标点和 EOF：`native_sentence_break.mjs` 独立生成结束状态，`native_kind_request.mjs` 支持带标点单句；129538 个独立句界及两次同次请求对照一致，Python 25 / Node 259 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限两句中文均带标点的独立拆段：在完整原输入上预读后词并独立扫描末句 EOF，150445 个独立句界、560801 个词元事件和同次请求 2 段/4 词/84 属性对照一致；Python 25 / Node 259 项通过，Wine 默认保留。

- ✅ [2026-12-05] 恢复中文前端到后端音素映射：`native_phone_mapping.mjs` 从本机版本 0 网络内存解析 114 项映射，`pron-map-probe-hook.c` 与 `compare_pron_map.mjs` 对照四个同次词典候选及各 1025 个原函数边界；正常追踪、音频哈希和 Python 25 / Node 263 项通过，完整韵律和声学输入仍未覆盖，Wine 默认保留。

- ✅ [2026-12-05] 连接受限独立中文请求至原后端音素：`native_kind_request.mjs` 对已选词典候选执行独立映射，新增 `capture:kind-quote-pipeline` 同次追踪；4 请求、7 段、273 类别属性和 7 词/49 个后端码与原版一致，Python 25 / Node 264 项通过；完整韵律及声学输入未覆盖，Wine 默认保留。

- ✅ [2026-12-05] 连接受限单汉字至独立 CPU 编码器：`native_single_han_encoder.mjs` 从单候选词典与本机音素表生成默认语速输入，十个同次原请求的词链及编码器张量一致；三个实际合成样本长度与原版一致、波形相关系数约 0.9999967–0.9999999，重复运行及 Python 25 / Node 265 项通过。其他文本、完整韵律与生产验收未完成，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限多字单词的第三声编码器输入：`native_han_word_encoder.mjs` 从独立词典及原第三声状态机生成默认语速输入，7 个同次词链/后端码/编码器张量一致；3 个实际 CPU 合成与原版长度一致、相关系数约 0.9916–0.9963。分层发现编码器及部分解码器中间数值差异，Python 25 / Node 267 项通过；完整韵律与生产验收未完成，Wine 默认保留。
- ✅ [2026-12-05] 连接受限中文双词的独立 CPU 编码器输入：`native_two_han_words_encoder.mjs` 校验上下文源音素及后端码并拒绝前词末尾第三声，`compare_two_han_words_encoder.mjs` 对照 23 个同次原请求；Python 29 / Node 296 测试通过。三个实际合成样本中一例比原版多 300 个采样，Wine 默认保留。

- ✅ [2026-12-05] 增加原第三声组隔离追踪：`tone-group-trace-hook.c` 记录真实函数输入和输出，`tone_group_reference.mjs` 及比较脚本校验完整性、独立状态机和受限韵律词音节数；13 个请求的 42 次调用、74 音节及 Python 29 / Node 298 测试通过。带探针对照音频哈希一致，长句四音节词在初始词链已是白名单实体，实体发音及一般韵律分组仍待恢复，Wine 默认保留。

- ✅ [2026-12-05] 连接受限中文白名单实体的声学输入：`native_han_word_encoder.mjs` 验证原样规范化及唯一词典候选，双词研究入口验证实体上下文；七个实体、一个双词句和既有 23 个双词回归通过，Python 29 / Node 300 测试通过。两个实际 CPU 样本比原版少 300 个采样，保留 Wine 默认。

- ✅ [2026-12-05] 恢复受限大写英文单候选发音：`native_english_word_encoder.mjs` 与 `native_cross_word_pronunciation.mjs` 在混语未命中时支持 3–6 字母单候选词；八个单词、一个短句的原词链与编码器输入及 Python 29 / Node 301 测试通过。三个 CPU 样本长度一致、相关约 0.9995–1，未知词和完整英文仍未验收，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限未登录大写词拼读：英文单词及短句研究入口对混语未命中、词典无候选的 3–6 字母使用原拼读表；八个单词、三个短句及原模式 3/4 共 11 词例同次对照通过，Python 29 / Node 301 测试通过。QZXPL 的 CPU 音频多 600 采样，多候选和完整英文仍未验收，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限双字词第三声边界：`native_two_han_words_encoder.mjs` 在两个无实体双字词的已验证形态分别处理词内声调并连接边界；19 个同次原输入、普通和白名单双词回归及 Python 29 / Node 302 测试通过。一个 CPU 样本少 300 采样，其他跨词变调及生产验收仍未完成，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限大写多候选发音：英文单词研究入口独立建立中文词性映射，短句入口使用原上下文候选规则；11 个单词、14 个短句同次原词链和编码器对照以及 Python 29 / Node 302 测试通过。三个 CPU 样本长度一致但波形数值仍有差异，Wine 默认保留。

- ✅ [2026-12-05] 修复未登录大写词拼读范围：原版 `OPENAI`/`CHATGPT` 的最终模式 4 输出并非逐字母拼读，`native_english_word_encoder.mjs` 改为拒绝 5 字母及以上无候选大写词，防止错误发音。真实输入保护及 Python 29 / Node 302 测试通过；继续追踪规则发音与拼读回退，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限大写拼读判定：`native_spellout.mjs` 从本机资源读取类别位，隔离 `spellout-decision-probe-hook.c` 和比较器对照原 `199840` 的 8582 项；既有拼读 65558 项、参考音频哈希和 Python 29 / Node 304 测试通过。判定尚未接入完整发音，Wine 默认保留。

- ✅ [2026-12-05] 连接受限大写模式 4 发音：`native_english_word_encoder.mjs` 按原类别判定选择拼读或独立 LTS 和音节切分；19 个请求、六个旧分支和十个短大写拼读同次对照及 Python 29 / Node 304 测试通过。OPENAI/QZXPL 的 CPU 输出仍多 300/600 采样，Wine 默认保留。

- ✅ [2026-12-05] 扩展受限长大写词：英文单词及上下文候选入口覆盖 7–10 字母词典、模式 4 拼读和 LTS；27 个长词请求、一个六字母回归及 Python 29 / Node 304 测试通过。三个 CPU 样本长度一致但波形数值不同，Wine 默认保留。

- ✅ [2026-12-05] 定位原复合词提供器：`compound-context-trace-hook.c` 和比较器核验实际虚方法及返回状态，六个同次请求、同句音频哈希及 Python 29 / Node 305 测试通过。`21c340` 分解和 `21a9a0` 组装算法仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 追踪原复合词片段：`compound-segment-trace-hook.c` 在隔离参考中记录分解结果，比较器核验同次外层状态与片段发音；十个请求、同句音频哈希及 Python 29 / Node 306 测试通过。独立分解搜索仍未完成，Wine 默认保留。

- ✅ [2026-12-05] 追踪原复合词候选检查：`compound-candidate-trace-hook.c` 记录原候选模式和缓存状态，九个请求共 112 次检查及 Python 29 / Node 307 测试通过。同句音频哈希一致，简单词典预测有 10 次不符，评分资源与搜索仍待复刻，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限复合词评分：`native_compound_scores.mjs` 内存解析原压缩词汇表及评分数组，隔离评分追踪与比较器验证九个请求的 59 次原评分和 51 个已评分候选门限；Python 29 / Node 310 测试及同句音频哈希通过。完整候选与搜索未完成，Wine 默认保留。

- ✅ [2026-12-05] 追踪复合词候选来源：隔离记录语言、长度上限及两条提供器链方法偏移，差异样本的 23 个候选、12 个评分门限和同句音频哈希通过；Python 29 / Node 310 测试通过。实际逐提供器命中及完整搜索仍待恢复，Wine 默认保留。

- ✅ [2026-12-05] 恢复独立英文词尾识别：`native_english_suffix.mjs` 实现原静态优先规则，隔离探针的 7600 个输入与原函数完全一致；六次请求第一提供器 62 次查询、同句音频哈希和 Python 29 / Node 312 测试通过。词根、形态回退及完整搜索仍待完成，Wine 默认保留。

- ✅ [2026-12-05] 追踪原词根查询：隔离记录显式长度片段及函数返回，八个有效请求的 33 次词根查询、同句音频哈希和 Python 29 / Node 312 测试通过；发现五个普通词典命中仍被原函数拒绝，继续恢复内部筛选，Wine 默认保留。

- ✅ [2026-12-05] 恢复独立英文发音候选筛选：`native_pronunciation_selector.mjs` 按原静态初始化和本机音素属性执行筛选，原函数人工对照 19245 项零差异；修复拼写片段搜索忽略大小写，实际同次候选对照通过。
- ✅ [2026-12-05] 恢复受限英语词根候选：`native_compound_stem.mjs` 复用原词性属性组选择及独立筛选，九请求的 46 次查询、22 次筛选和 17 个保留发音/词性编号一致；Python 29 / Node 315 项及同句音频哈希通过。完整词形变换、复合词搜索及服务替换仍待完成，Wine 默认保留。

- ✅ [2026-12-05] 恢复独立 EnUS 词形规则元数据：`native_english_morphology_rules.mjs` 的32类音素追加、词性转换及标志与四次同次原初始化表一致；隔离追踪关联37次原完整词形调用及7个成功输出，Python 29 / Node 318 项和同句音频哈希通过。独立词形状态机、搜索及服务替换仍待完成，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限普通词形规则应用：`native_compound_apply.mjs` 实现属性转换、全局去重及无匹配时的首词根回退，十请求18次应用、20个输出和3次回退与原版一致，包含普通ER/IY追加；Python 29 / Node 319 项及同句音频哈希通过。S/D特殊变化、末音素替换、多规则原调用及完整请求仍待恢复，Wine 默认保留。

### 原默认韵律、数字来源及Sonic贯通

- ✅ [2026-12-06] 普通中文标点和ASCII英文单句复用原默认状态机，按完整词性上下文选择发音；中文57条、英文74条同次参考的后端、全部beforeQuote字段和编码器/速度张量一致。
- ✅ [2026-12-06] 从1eff30真实调用点1eb8b9阅读1eb6c4/1e4238，恢复规范化输出来源、单输出词性继承与连续边界保护；19条数字/日期/时间/金额/量词/序数/百分数请求的完整模型输入一致。新增`native_normalized_origins.mjs`及严格比较入口；合计150条原请求回归通过。
- ✅ [2026-12-06] `cpu_worker.py`逐文本段应用原21档float32 Sonic/quality1，拼接原fmt18 WAV，ready前检查系统Sonic；39条/60段参考完整WAV字节及真实API42次逐段输出一致。
- ✅ [2026-12-06] 组合采集严格支持纯英文无中文第三声调用，并保存规范化调用点RVA；缺记录、残留文件及失败计数仍拒绝。
  - Python31/Node385、HTTP10/任务6及59次正式模型合成通过，包含并发、断连、崩溃恢复和原AASC客户端。未知混语/结构化语法、完整原拆段、声音数值和长期质量仍待验收，Wine继续默认；捕获、模型、授权及音频未提交。

### 普通混语与原真实POS顺序

- ✅ [2026-12-06] `native_mixed_context_encoder.mjs`将原混语POS、中文FCS/RNN/CRF及英文整句候选/缩合词、原默认韵律贯通同一可取消线程；共享`native_han_phone_codec.mjs`。
- ✅ [2026-12-06] 原229940入口/出口隔离追踪定位并恢复“原文整链POS→每个规范化组POS”顺序，修复美元等实体词性；源编号按原当前语言定义恢复英文前词FCS属性，修复并发英文请求1/2失败。
  - 新37条来源/POS/分类/FCS/后端/默认韵律/声调/模型张量严格对照与原150条回归通过；四项新追踪不改变原WAV哈希。Python31/Node397与66次正式模型服务合成通过。
  - 中英文独立ASR复核及正确英文配置下CPU/Wine两句识别一致；波形数值、完整原拆段、其他字符/缩写/结构化输入及未覆盖混语状态继续验收，Wine仍默认。

- ✅ [2026-12-06] `native_english_context_source.mjs`按原阶段保存词典初始源，修复W/WA后接中文FCS误用最终拼读/混语编号；未知LTS/大小写/拼读同次对照通过。原1a812c/1a83xx的C locale字符串谓词334793项全通过，无未覆盖跳过；37条混语/规范化、150条基线、Python31/Node397和66次真实合成回归通过。

### 原句子字符与词元入口

- ✅ [2026-12-06] `native_sentence_character.mjs`以公开Unicode3.0属性和原规则恢复旧字符分支，65536码元/196608值与原DLL一致；附公开来源、固定摘要、生成器和Unicode许可，不含原私有表。
- ✅ [2026-12-06] 原表情和特殊词边界扩大到完整BMP上下文，846241/506317项通过。新增独立词元研究入口和数字0/10/60/61/66子状态，314419项status/类型/跨度/属性/光标/大小写状态全部一致，修复原非零status和标题字观察顺序。
  - Python31/Node406、HTTP10/任务6、原150条/混语26条及66次正式模型服务回归通过；并行过载曾触发2项旧英文3秒超时，减少并行负载后全量通过，未改阈值。
  - 非空资源、剩余词内状态和外层句界继续实施；研究机器未接服务拆段，Wine默认保留，未构建发布包。
