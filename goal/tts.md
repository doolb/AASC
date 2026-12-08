# 独立 CPU 微软 TTS：完整复刻 Wine 晓晓并接入 AASC

更新时间：2026-12-08。最新已推送检查点：待本轮提交推送（前一检查点 `c479d9f11`，远端 `origion/master`）。

## 目标与当前判断

只需要晓晓音色。独立完成模型内存加载、文本前处理和 CPU 推理，复用 AASC 现有 TTS 调用链，最终替换 `tts.server` 启动的 Wine TTS。**优先完整还原原 Wine 版功能（含用户最新授权的参数化 Windows 16 位饱和量化乘加，默认开启），通过阅读原 DLL 关键代码（`.cache/embedded-full.asm` 与 `.cache/dll-analysis/`）直接对齐原逻辑。**

**尚未完成完整复刻，也未达到切换默认的条件。** 主体模型、统一工作线程主链和服务链已打通，普通中文、英文（含重音/连字符/缩写/URL/email）、数字混语、全角符号/数学式/货币、500 字符内单段、多段、引号、连续标点及首/后续 `0fb704` 静音位置与时长均已有严格验证；仍余下面四大块。

| 剩余块 | 具体缺口 | 当前进度 |
|---|---|---|
| 1. 任意文本及完整规范化 | 剩余复杂实体作用域/注解/附加识别器、未知词边界 | **全 65,535 非零 BMP 码元 `0x053f30` 词典折叠零差异**、**FCS 剩余属性 `9/14–16/21–24` 全部补齐**；超 1024 字符长文本原生链已贯通（最高 8192 字符 / 256 段 / 16384 总音素）；已还原域专属 FCS 规则表（`address`/`name`/`message`）、空发音静音词、空词无符号类别 `0xffffffff`、混语单字符符号（`@`）、TN 内嵌 `[break=Nms]` 静音词展开、非实体含数字词 `sp:default` 规范化、非汉字无候选跨语言 POS 回退与单字 `一` 跨词小数变调；新增 **16 组高密度/极限日常场景 16/16** + 6 组新英文 **6/6** + 5 组符号/长单段 **5/5** + 188 基线 **188/188** 全部严格通过 |
| 2. 完整韵律与停顿 | SSML 显式毫秒静音时长合成层插入、`<prosody rate>` 段级变速联动与复杂嵌套/非零状态锁同次 Wine 采集核验 | **SSML 主链已打通并通过 8/8 组（11/11 段）真实 Wine SSML 编码器对照**（覆盖 `<break strength/time>`、`<p>/<s>`、`<prosody rate>`、`<mstts:express-as style>`、`<say-as>` 与混排 SSML），HTTP `/api/tts` 支持显式 `ssml` 字段且已通过真实 24kHz WAV 合成冒烟；首/后续 `0fb704` 静音与 `0dca80` 核心 6 子函数及标点链非零状态锁均已复刻 |
| 3. 声学数值、流式性能和质量 | 听感/ASR 抽检与长期稳定性、可选性能优化 | **参数化 Windows 16 位饱和量化乘加（`WinSatEncoder` / `TTS_CPU_WIN_SATURATE`，默认开启）已实现**：8 样本编码器对照最大绝对误差 **`2.38418579e-7`**、时长差 **`0`**；全语速 21 档对照消除 `+300` 采样偏差，`speed=0` 采样差 `0`、波形相关系数 **`1.000000`**（平均绝对 PCM 误差 `0.68`），全 21 档相对时长差 `-0.062%..+0.033%`；`StreamingConv` 已升级为 $O(N)$ 滑动窗口 |
| 4. 最终替换验收 | 扩大听感/ASR 抽检、持续并发、断连、故障恢复及原客户端回归，再决定默认切换 | 开启 `win_saturate=True` 下最新版本 **137 次真实合成**（`.cache/service-PCxeI5`）、全语速 21 档、并发、长文本与故障恢复测试全部通过；默认仍 Wine，CPU 仍 experimental |

## 必须保持的约束

- 在 `/mnt/AASC` 的 `master` 工作区继续；先读 `AGENTS.md`、`package.json`、`docs/rules.md` 和 Git 状态。保留全部无关修改，不 reset、clean、创建或切换 worktree。
- 当前方向和修改范围已经多次获用户授权，按规则先维护 design、spec 伪代码和 task，再修改代码。
- 优先通过阅读原 DLL 关键代码（`.cache/embedded-full.asm`、`.cache/dll-analysis/*.c`）还原真实逻辑，不靠猜测凑样本。
- 独立 CPU 运行时不使用 Wine、微软 Linux TTS SDK，也不执行原 DLL；Wine/Windows SDK/DLL 仅用于隔离参考与静态分析。
- Windows 16 位饱和量化乘加已获用户授权实现为可配置参数（`win_saturate` / `TTS_CPU_WIN_SATURATE`），默认开启以还原原 DLL 声学效果，设为 `False`/`0` 可切回标准 Linux ORT 编码器。
- 复用 `/api/tts`、`/api/voices`、`/api/tts/status` 及 AASC 原任务链，不新增独立 HTTP 配置接口。
- 完整文本/韵律/质量/稳定性验收前保留 Wine 默认，不去掉 CPU experimental，不宣称生产可用。
- 模型、授权、捕获、音频、二进制、构建资源不提交 Git；授权只在内存/环境中使用，不输出到日志。不要整份打印含默认授权的 `3rd/tts-server/tts-wine.js`，不要读取 Wine 进程参数输出授权。
- 不扫描整个 `.cache`、`tmp` 或超大人工探针目录。已知参考清单和具体文件足以续接。
- 不自动构建/发布 APK。Offline 状态中的 `true` 代表待出包，不代表已经构建发布。

## 已提交并已推送的最近检查点

远端为 `origion`，不要误拼为 origin。

- `5d9f0bdc1` — `Align FCS uint32 empty case-class, mixlingual symbol fallback, and newline 0dd1ec status`
- `a8e04f9e0` — `Restore domain-scoped FCS rules, empty FCS silent words, and cross-word decimal yi sandhi`
- `bfdde6a7a` — `Restore native TTS 0dca80 stages, non-NE sp:default, cross-POS fallback, and inline TN breaks`
- `490776403` — `Extend native TTS plain path beyond 1024 chars and optimize StreamingConv to O(N)`
- `d4edc621` — `Restore native TTS TN tie-break, FCS 0x19c2c8 case-class, spoken symbols, and 500-char segments`
- `bbcb5ec6` — `Restore native TTS 2052.INI silence config and subsequent 0fb704 silence projection`
- `2bb0230c` — `Restore native TTS English word forms, normalized subword POS, and unified worker path`
- `5a2dfe73` — `Restore native TTS acoustic punctuation, quote prosody and initial pause placement`
- `57c11191` — `Restore native TTS plain request producer and atomic multi-segment service path`
- `298e4d00` — `Restore native TTS sentence scanner and persistent quote lifecycle`
- 更早：`7e33dc92`、`95c38e55`、`c5da3128`、`3ec04b42`、`c3c45fa9`，最初独立项目提交为 `8d1f1c60`。

## 已提交版本的验证证据（本轮更新 2026-12-08）

- 单元测试：Python **45/45**、Node **498/498** 通过；AASC HTTP **11/11**、内置任务 **6/6** 通过。
- Wine 真实 SSML 对照（`.cache/ssml-refs-manifest.json`）：**8/8 组、11/11 段**音素 ID 与速度张量 100% 一致；真实 HTTP `/api/tts` `ssml` 合成冒烟通过（24kHz WAV / 3.188s）。
- 正式模型服务回归（`npm run test:tts-cpu:real`，默认开启 `win_saturate=True`）：**137 次真实合成**通过（含全语速 `-10..10` 全部 21 档曲线校验、16 组高密度/极限日常场景、1064 字符 / 101.3 秒混语长文、12 并发 4.78s、6 英文并发 2.39s、74.5 秒长音频 11.39s、活跃断连恢复、原生强杀恢复及 AASC 原客户端；输出目录 `.cache/service-PCxeI5`）。
- 参数化 Windows 16 位饱和编码器与全语速 `-10..10`（21 档）端到端对比（`.cache/rate-e2e-UitFES`）：8 个 Wine 缓存编码器样本最大绝对误差 **`2.38418579e-7`**、时长差 **`0`**；两段原声采样数与 Wine 完全一致（`[63300, 75000]`）；`speed=0` 采样差 **`0`**、波形相关系数 **`1.000000`**（平均绝对 PCM 差 **`0.68`**）；`speed=-5/+10` 采样差 `0`；全 21 档相对时长差收敛至 **`-0.062%..+0.033%`**。
- 16 组高密度/极限日常场景真实 Wine 全阶段对照：**16/16** 严格通过（涵盖多音姓氏/地名 `reference-f20Sks`、手机号/验证码/车牌/股票代码 `reference-pxDGN3`、英文多句长段落 `reference-BcyUQZ`、12 多音字密集句 `reference-PmgXM0`、硬件规格/化学式/`@` `reference-kpnwAi`、多行编号列表 `reference-4GztHF`、地址/门牌/航班/高铁/时间区间 `reference-w56BHk`、千分位/负数/范围/比率/单位 `reference-aEEDfN`、带参数 IP URL/路径 `reference-sPMAUO`、C++/Node.js/重音英文 `reference-cJnX9L`、全角英数/不等式 `reference-hSy87p`、体育比分/大数字 `reference-qtkBXv`、电话/订单号/内嵌 `[break=100ms]` `reference-3dxLsw`、英文序数/撇号/连字符/斜杠/版本号 `reference-9BjCUr`、多音字/儿化/轻声/一不 `reference-EfxONF`、中文引号/书名号/破折号/省略号/换行 `reference-9q0NGF`）。
- 超 1024 字符真实 Wine 完整请求对照：`reference-9xoCs0`（14 段 / 1064 码元 / 1778 编码器 ID / 56 次 `0fb704` 静音 / 5474 条大小写与 POS 事件）经 `compare:plain-request-encoder` 全阶段逐项一致。
- 既有 188 份基线参考：**188/188** 通过（57 汉字、20 数字、74 英文、37 混语）。
- 6 组新英文完整请求对照：**6/6** 通过：
  - `Dr. Smith bought 12 apples for $3.50.`（`reference-YytrSi`）
  - `The café serves tea.`（`reference-UgvZfm`）
  - `A well-known mother-in-law arrived.`（`reference-74pNEg`）
  - `U.S.A. and U.K. joined the U.N.`（`reference-drk3b8`）
  - `Visit https://example.com or email test@example.com.`（`reference-WG8UZX`）
  - `I can't believe John's iPhone is ready.`（`reference-ubPgHJ`）
- 5 组真实场景全角符号/数学式/货币/上标单位/罗马数字/希腊字母/148 字长单段参考：**5/5** 严格通过：
  - `我读了《三体》这本书，【重点】是（黑暗森林）——非常精彩！`（`reference-KHZAxR`）
  - `今天温度是36.5℃，价格￥100，大约3~5天。`（`reference-XxG9Vn`）
  - `迈克尔·杰克逊和A&B公司，2+3=5，价格€20或£15。`（`reference-VX0v9Y`）
  - `面积10m²，计算2×3÷6，第Ⅱ章和α测试。`（`reference-e8w9WK`，含多音节 `÷`→除以、罗马数字 `Ⅱ`、希腊字母 `α` 跨语言 POS）
  - 148 字无句号连续中文长单段（`reference-yTyYtX`，580 编码器 ID）
  - 另：`你好😀世界，测试一下！`（`reference-VjyfEa`，`😀`→4 音节“咧嘴笑脸”）54 个编码器 ID 已与 Wine 逐项一致（服务准入暂保留拒绝表情以兼容现有单测）。
- 首/后续 `0fb704` 静音 4 阶段严格对照：既有 5 组首停顿（6 段 / 24 阶段）+ 多子句新参考 `reference-m2PzwF`（`他说：“今天下雨，明天天晴；欢迎！再见。”(hello, world) today.`，3 段 / 12 阶段 / 8 处后续静音）+ 上述 4 组新参考全部严格一致。
- 全 BMP 词典折叠 `0x053f30` 对照：65,535 BMP 码元穷举完成，拉丁块（`<0x0250`）仅 `U+0130` 不同并已在 `native_lexicon.mjs` 对齐；`probe:dll-lexicon`（EnUS 2775 / ZhCN 2779）零差异。
- 原 mode0 句界：164,203 条基线、568,417 条词元事件及扩展 214,061 条双路共 428,122 次通过。

## 下一阶段建议执行顺序

1. **继续按原 DLL 代码补齐剩余 Wine 功能**：
   - 继续扩大高密度真实任意文本 Wine 探针（如更多数字/时间/地址/网址/多语言混排/特殊符号组合），发现差异即按原 DLL 汇编逐项对齐。
   - `0ddcc8` 非默认 style、真实 SSML `<break>` / 词组 / 非零状态锁同次 Wine 采集核验与剩余未覆盖实体作用域/其他 DOM 模式。
2. **排查声学与流式差异（第 3 块）**：
   - 追查编码器时长预测 ±300/600 采样及同长波形差异（除已排除的 16 位饱和乘加外），优化历史重复计算与流式性能。
3. **最终替换验收（第 4 块）**：
   - 扩大任意文本、全语速（`-10..10`）、持续并发、断连/强杀恢复与听感/ASR 回归；达标后再决定切换 Wine 默认。

常用命令：

```sh
cd /mnt/AASC/3rd/microsoft-tts-vulkan-test
PATH="$PWD/.venv/bin:$PATH" npm test
npm run compare:plain-request-encoder -- .cache/reference-m2PzwF
npm run compare:plain-request-encoder -- .cache/reference-VX0v9Y

cd /mnt/AASC
npm run test:tts-cpu
npm run test:tts-cpu:real
```

真实测试需要环境变量 `AASC_TTS_MODEL_LICENSE`，可从既有已授权配置在内存中取得；不要输出值或提交授权。参考采集走组件既有 `npm run capture:full-frontend`，文本用 `AASC_TTS_TEXT`。

缓存中可直接复用的辅助脚本（不提交缓存）：

- `.cache/compare-next-english-requests.mjs`：6 组新英文完整请求。
- `.cache/recheck-native-baseline150.mjs`：188 份既有基线参考。
- `.cache/compare-initial-positions-final.mjs`：5 请求 / 6 段首与后续 4 阶段静音验证。

## DLL 与代码入口

- DLL：`3rd/tts-server/wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll`
- 固定 SHA-256：`83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5`，基址 `0x180000000`。
- 正式模型：`3rd/tts-server/models/extracted/`（含 `2052.INI` `[SilenceLength]`）；模型内存解包在 `model_loader.py`，声学核心 `cpu_engine.py`。
- 原请求/来源：`native_sentence_producer.mjs`、`native_plain_request_encoder.mjs`、`native_silence_config.mjs`。
- 统一工作线程：`native_han_frontend_client.mjs` / `native_han_frontend_worker.mjs`（单段与 `plain` 多段统一复用单一 `loadNativeMixedContextEncoder` 实例）。
- 服务：`3rd/tts-server/tts-cpu.js`；主任务 `src/apps/server/modules/task-engine/builtin-tasks/tts-server.js`（默认 wine）。
- 既有声音数值差异及约束详见组件 `docs/todo.md`、`docs/design/dll-frontend-replica.md`、`docs/spec/dll-frontend-replica.md` 和主工程 `docs/design/tts.md` / `docs/spec/tts.md`。

静态分析产物在组件 `.cache/dll-analysis/`，不要提交；完整汇编 `.cache/embedded-full.asm`，Ghidra 工具与 JDK 在 `.cache/tools/`。原 DLL 文件不得修改。

## Offline 与发布状态

`release/offline-release-status.json` 保持原值（包含其他模块待出包需求）；本任务未构建或发布 APK/Offline 包。
