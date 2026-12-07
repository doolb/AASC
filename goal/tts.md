# 独立 CPU 微软 TTS：完整复刻 Wine 晓晓并接入 AASC

更新时间：2026-12-06。用户要求保存本文件，在新会话继续；当前会话到此交接，不再推进代码。

## 目标与当前判断

只需要晓晓音色。独立完成模型内存加载、文本前处理和 CPU 推理，复用 AASC 现有 TTS 调用链，最终替换 `tts.server` 启动的 Wine TTS。

**尚未完成完整复刻，也未达到切换默认的条件。** 主体模型和服务链已打通，普通中文、英文、数字混语、多段、引号及连续标点已有实际验证；仍余下面四大块。不能把样本通过率当作整个 Wine 功能的完成百分比，也不能可靠承诺总剩余工期。当前英文子任务文档的 12–24 小时仅为该子任务初始估算，不是整个目标的交付时间。

| 剩余块 | 具体缺口 | 当前进度 |
|---|---|---|
| 1. 任意英文及完整规范化 | 非 ASCII 字母（含较新非拉丁 Unicode 折叠）、词形/缩写/专名、规范化子词语言与来源、实体作用域、附加识别器及注解 | 6 组新英文 **6/6** + 4 组真实全角符号/数学式/货币/148字长单段 **4/4** 严格对照通过；已按原 DLL 代码修正 TN 同代价分支（`FUN_1801c7b48`）、FCS 属性 1/4/7 大小写类别（`0x18019c2c8`）、主词典发声符号（`&`/`+`）与 500 字符单段上限；正式模型 **103 次真实合成**通过；剩余复杂实体作用域/未知词/附加识别器继续推进 |
| 2. 完整韵律与停顿 | 词组映射/预测器、复杂来源/状态锁、其他 DOM/分段模式及语速边界 | 首停顿与**后续 `0fb704` 静音词位置/时长**已从 `2052.INI` `[SilenceLength]` 独立加载并在每段 4 阶段严格核验通过（既有 5 组首停顿 + 多子句新参考 `reference-m2PzwF` 共 9 段 / 36 阶段 / 15 处后续静音全匹配）；词组映射/预测器、非零状态锁与其他 DOM 模式继续推进 |
| 3. 声学数值、流式性能和质量 | 编码器时长预测、解码/声码器差异；历史重复计算；听感/ASR 和长期性能 | 仍有约 ±300/600 采样及同长波形差异；模型输入一致不等于音频等价 |
| 4. 最终替换验收 | 在上述修复后扩大任意文本、全语速、持续并发、断连、故障恢复及原客户端回归，再决定默认切换 | 已提交版本 95 次真实合成和恢复测试通过，但最新未提交英文改动尚未重跑全量；默认仍 Wine，CPU 仍 experimental |

## 必须保持的约束

- 在 `/mnt/AASC` 的 `master` 工作区继续；先读 `AGENTS.md`、`package.json`、`docs/rules.md` 和 Git 状态。保留全部无关修改，不 reset、clean、创建或切换 worktree。
- 当前方向和修改范围已经多次获用户授权，不要重复询问是否继续。按规则先维护 design、spec 伪代码和 task，再修改代码。
- 独立 CPU 运行时不使用 Wine、微软 Linux TTS SDK，也不执行原 DLL；Wine/Windows SDK/DLL 仅用于隔离参考与静态分析。
- 暂不实现 Windows 量化乘加的 16 位饱和兼容；不能擅自把它加回当前范围。
- 复用 `/api/tts`、`/api/voices`、`/api/tts/status` 及 AASC 原任务链，不新增独立 HTTP 配置接口。
- 完整文本/韵律/质量/稳定性验收前保留 Wine 默认，不去掉 CPU experimental，不宣称生产可用。
- 模型、授权、捕获、音频、二进制、构建资源不提交 Git；授权只在内存/环境中使用，不输出到日志。不要整份打印含默认授权的 `3rd/tts-server/tts-wine.js`，不要读取 Wine 进程参数输出授权。
- 不扫描整个 `.cache`、`tmp` 或超大人工探针目录。已知参考清单和具体文件足以续接；有些探针目录含大量文件。
- 不自动构建/发布 APK。Offline 状态中的 `true` 代表待出包，不代表已经构建发布。

## 已提交并已推送的最近检查点

远端为 `origion`，不要误拼为 origin。

- `5a2dfe73` — `Restore native TTS acoustic punctuation, quote prosody and initial pause placement`
- `57c11191` — `Restore native TTS plain request producer and atomic multi-segment service path`
- `298e4d00` — `Restore native TTS sentence scanner and persistent quote lifecycle`
- 更早：`7e33dc92`、`95c38e55`、`c5da3128`、`3ec04b42`、`c3c45fa9`。最初独立项目提交为 `8d1f1c60`。

交接时整个仓库 HEAD 为其他模块的 `15c7dd4a`。它不是本任务的新 TTS 检查点；其他模块的修改与提交必须保留。

## 已提交版本的验证证据

最近完整自测为 Python **31** / Node **451**，AASC HTTP **10** / 内置任务 **6**；正式模型服务 **95 次合成**通过。

- 包含 12 路并发、6 路英文并发、4 路多段请求逐字节一致、5 档语速、长文本、活跃断连恢复、原生进程强杀恢复及 AASC 原客户端。
- 本机一次观测：启动约 1.58 秒；74.5 秒长音频生成约 7.66 秒。不是部署环境的性能保证。
- 原 188 份既有参考均一致：57 汉字、20 数字参考、74 英文、37 混语；其中有重复文本的不同同次采集，不能说是 188 个不同文本。
- 引号/多段共 28 请求、92 段的来源、完整 POS、类别、后端、标点/quote 前后状态、第三声及全部编号/速度张量通过。首静音新增的 5 请求/6 段也已核验首次候选及插入位置；后续静音位置没有独立投影。
- 四组新 hook 前后 WAV SHA-256 一致，未靠探针改变实际输入。
- 原 mode0 句界：164203 条基线及 568417 条词元事件；扩展 214061 条连续/reset 双路共 428122 次通过。实际特殊词、词内状态及 Unicode 专项详见组件文档。

本机证据日志（日志/音频不提交）：

- `tmp/tts-acoustic-punc-unit-final.log`
- `tmp/tts-acoustic-punc-http.log`
- `tmp/tts-acoustic-punc-real-final.log`
- `3rd/microsoft-tts-vulkan-test/.cache/service-ulhc3v/report.json`
- `tmp/tts-native-baseline150-plus37-final.log`
- `tmp/tts-acoustic-initial-positions-final.log`

注意：早期 `tmp/tts-acoustic-punc-all-final.log` 曾记录 5 个后续静音检查失败，原因是错误地假设已就绪调用不会再插入静音词。该假设已被原第三次调用推翻；后续比较 scope 已明确收窄。失败日志保留，不能把后续身份检查描述成完整位置算法通过。

## 当前英文阶段完成状态（2026-12-06 更新）

本阶段英文词形/规范化上下文改动、工作线程统一收敛与服务准入扩展已完成全量回归（Python **31/31**、Node **452/452**、6 组新英文 **6/6**、188 基线 **188/188**、5 组首停顿 **5/5**、AASC HTTP **10/10**、内置任务 **6/6**、正式模型服务 **99 次合成**通过，含 12 并发、6 英文并发、74.5 秒长文本、断连/强杀恢复与原客户端）。

下一步重点转入剩余第 2、3 块：**后续 `0fb704/1e08a0` 静音词位置/时长**、**剩余声学时长差（±300/600 采样）与流式性能**，以及复杂实体作用域/未知词扩展；验收完成前保留 Wine 默认与 CPU experimental。

已修改：

- `3rd/microsoft-tts-vulkan-test/native_kind_request.mjs`
- `3rd/microsoft-tts-vulkan-test/native_mixed_context_encoder.mjs`
- `3rd/microsoft-tts-vulkan-test/native_english_word_encoder.mjs`
- `3rd/microsoft-tts-vulkan-test/native_cross_word_pronunciation.mjs`
- `3rd/microsoft-tts-vulkan-test/native_case_pronouncer.mjs`
- `3rd/microsoft-tts-vulkan-test/native_han_phone_codec.mjs`
- 组件 `docs/design/dll-frontend-replica.md` 与 `docs/spec/dll-frontend-replica.md`

新增未跟踪：

- `3rd/microsoft-tts-vulkan-test/native_english_word_text.mjs`
- `3rd/microsoft-tts-vulkan-test/docs/task/2026-12-06_英文词形与规范化语言上下文复刻.md`

本阶段做了这些实际改动：

1. 解耦原始词 POS 条件和最终英文发音词形；原 POS 的 ASCII 条件保留，发音词形允许 Latin/组合标记/连字符。
2. 规范化产生的子词使用主 ZhCN 候选，保留原两阶段 POS 顺序；不再把 URL/email 子词一律送 EnUS 候选。
3. 主 ZhCN 词典已有读音优先保留，混语真实命中仍可后写回；`U/K/N/T/P` 等不能一概英文拼读。新增 `primaryLatin` 和 `encodePrimary` 桥，目前明确限制已覆盖的 ASCII 主语言读音形态。
4. 连字符词放入原大小写网络：`well-known` 输出 `well known`，`mother-in-law` 输出 `mother in law`。保留原片段提供器及音节恢复，没有直接改成整词 LTS。

当前同次完整请求对照：

| 请求 | v2 状态 | 参考目录（组件 `.cache/` 下） |
|---|---|---|
| `Dr. Smith bought 12 apples for $3.50.` | 通过 | `reference-YytrSi` |
| `The café serves tea.` | 通过（已修复单候选走跨语言 `contextual`） | `reference-UgvZfm` |
| `A well-known mother-in-law arrived.` | 通过 | `reference-74pNEg` |
| `U.S.A. and U.K. joined the U.N.` | 通过 | `reference-drk3b8` |
| `Visit https://example.com or email test@example.com.` | 通过 | `reference-WG8UZX` |
| `I can't believe John's iPhone is ready.` | 通过 | `reference-ubPgHJ` |

证据：`tmp/tts-next-english-requests-compare-v2.log`；清单为组件 `.cache/next-english-request-manifest.json`。缓存 `.cache/next-english-request-initial-comparison.json` 已被 v2 脚本覆盖为当前 5/6 结果，名称里的 initial 不代表仍是旧结果。

当前分支另有 16 项相关 Node 局部测试通过，但新路径专属测试和全量回归尚未补齐。

### café 的精确断点

- 原 EnUS 词典确有一个 `café` 候选。
- 原 POS 对它走空主语言候选，最终发音来自 EnUS/source10；不能为了发音把其 POS 改成普通 ASCII 英文。
- 当前 `isNativeEnglishPronunciationWord('café')` 已返回 true，失败已经不在最外层字符保护。
- 独立 `loadNativeEnglishWordEncoder(...).prepare('café', {tag:80})` 在 `native_english_word_encoder.mjs` 的单候选分支失败：`analyze([word])` 返回的发音为空，当前约第 62 行断言拒绝。
- 新会话先检查 `analyzeNativePosWords` / 候选及原 source10 的精确 POS/首候选回退顺序。不要仅删除断言或随便取首项；这是待验证方向，不是已确认修法。

### 尚未接入服务的边界

最新 5/6 仅是独立研究路径的完整对照。`native_plain_request_text.mjs` 的服务准入仍限制带内部单点缩写、字母间连字符、非 ASCII Latin 和 `@`；没有把这些新结果开放为服务默认路径。

`native_han_frontend_worker.mjs` 的普通英文分支仍加载旧 `native_english_phrase_encoder.mjs`。新会话必须在验证后解决普通英文与 mixed/plain 的主词典优先级一致性，不能只改研究入口就宣称服务接通。

### 词典大小写必须继续核验

原词典折叠 `0x053f30` 调 `0x074f54`，参数 locale `0x0400`、flag `0x0100`（LCMapString 小写）；与原谓词使用的 CRT `towlower` 不同。`native_lexicon.mjs` 当前用 JS `toLowerCase()`；Unicode 扩展/长度变化尚未全面验证。不要把先前“CRT 只折叠 ASCII”的结论错误套到词典。计划增加 BMP/组合文本隔离对照，再决定是否修正。

## 下一会话建议执行顺序

1. 读本文件、AGENTS、package scripts、最新 Git 状态和上述英文 task；保留现有未提交实现及所有无关改动。
2. 修复并严格验证 `café`；补英文词形/POS/主词典优先级/规范化子词候选及 Unicode NLS 对照，扩充未知词与大小写/缩写样本。
3. 重跑新 6 组完整请求、既有 188 参考、多段/引号与首停顿参考；补新路径专项测试。失败必须保留，不能过滤成通过。
4. 全量通过后才扩展现有 worker/服务候选准入，随后执行普通测试和正式模型回归；再按已授权范围提交并推送本任务文件。
5. 继续恢复后续静音位置/时长和完整规范化/来源作用域、剩余声学/流式与质量问题，最后做替换验收。未达到要求不切换 Wine。

常用命令：

```sh
cd /mnt/AASC/3rd/microsoft-tts-vulkan-test
PATH="$PWD/.venv/bin:$PATH" npm test
npm run compare:plain-request-encoder -- .cache/reference-UgvZfm
npm run compare:acoustic-punctuation -- .cache/reference-sb5GH2

cd /mnt/AASC
npm run test:tts-cpu
npm run test:tts-cpu:real
```

真实测试需要环境变量 `AASC_TTS_MODEL_LICENSE`，可从既有已授权配置在内存中取得；不要输出值或提交授权。参考采集走组件既有 `npm run capture:full-frontend`，文本用 `AASC_TTS_TEXT`。

缓存中可直接复用的辅助脚本（不提交缓存）：

- `.cache/compare-next-english-requests.mjs`：6 组完整请求，重跑会覆盖 initial-comparison JSON。
- `.cache/recheck-native-baseline150.mjs`：188 份既有参考；来自已知清单，不扫描整个缓存。
- `.cache/compare-acoustic-punc-all-final.mjs`：28 请求，早期版本的补充静音断言曾过强；以当前比较器 scope 和独立 5 组首停顿重跑结果为准。
- `.cache/compare-initial-positions-final.mjs`：5 请求/6 段首停顿验证。

## DLL 与代码入口

- DLL：`3rd/tts-server/wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll`
- 固定 SHA-256：`83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5`，基址 `0x180000000`。
- 正式模型：`3rd/tts-server/models/extracted/`；模型内存解包在 `model_loader.py`，声学核心 `cpu_engine.py`。
- 原请求/来源：`native_sentence_producer.mjs`、`native_plain_request_encoder.mjs`；一请求新建 scanner，各段保持状态，后段来源不能用删除换行后的段长累计。
- 工作线程：`native_han_frontend_client.mjs` / `native_han_frontend_worker.mjs`；队列、取消、超时、故障重建和原子多段回包保持。
- 服务：`3rd/tts-server/tts-cpu.js`；主任务 `src/apps/server/modules/task-engine/builtin-tasks/tts-server.js`（默认 wine）。
- 既有声音数值差异及约束详见组件 `docs/todo.md`、`docs/design/dll-frontend-replica.md`、`docs/spec/dll-frontend-replica.md` 和主工程 `docs/design/tts.md` / `docs/spec/tts.md`。

静态分析产物在组件 `.cache/dll-analysis/`，不要提交。`acoustic-emit-lift.c`、`acoustic-punctuation-lift.c`、`acoustic-punc-loader-lift.c`、`acoustic-phones-lift.c` 是本阶段主要反编译产物；完整汇编 `.cache/embedded-full.asm`。Ghidra 工具与 JDK 在组件 `.cache/tools/`。Ghidra 可能将安全 cookie 调用误推断为破坏返回值，既有只读导出脚本会在分析副本中 NOP 该调用；原 DLL 文件不得修改。

## Offline 与发布状态

交接时 `release/offline-release-status.json` 为：`servicePackage=true`、`minApk=true`、`dependenciesPackage=true`、`taskCodePackage=false`、`voiceDisplayNodePackage=true`。其中包含其他模块待出包需求，保持原值；本任务没有构建或发布 APK/Offline 包。
