# 变更日志

### 微软 TTS Vulkan 独立测试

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
