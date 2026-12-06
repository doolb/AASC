# 原 DLL 参考验证

在本组件目录执行普通自测：

```sh
PATH="$PWD/.venv/bin:$PATH" TMPDIR=/mnt/AASC/tmp npm test
```

普通自测不运行 Wine。以下命令是显式隔离参考工具，要求保留本机原 Wine 运行文件和授权资源，不能作为 CPU 服务依赖：

```sh
npm run probe:dll-tones
npm run probe:dll-lexicon
npm run probe:dll-lts
npm run probe:dll-wordbreaker
npm run probe:dll-syllables
AASC_TTS_TEXT='我很好，想买两把雨伞。' npm run capture:reference
npm run compare:reference -- .cache/references.json ../tts-server/models/extracted .cache/comparison.json
```

probe 还需要 MinGW；版本不符会在调用内部函数前拒绝。reference 列表为本地 JSON 数组，每项包含 text 和 directory（capture 输出的参考目录）。差分会读取全部编码器分句，完整匹配才退出 0。输出报告区分词界、声调和音素差异；实验不支持某项输入也会报告失败。

模型语言资源仍留在授权模型目录，CPU 服务自动只读加载 ChineseToneData、EnUS 属性词典、LTS 及原音节化。缺少原资源时保留有限兼容路径，损坏则报错。运行时不执行 DLL，不需要 Wine；系统libsonic用于原21档语速，启动时校验必要函数，eSpeak NG 只用于缺资源或未支持拉丁字符的 IPA 兼容。

不要提交 .cache 内的工具、探针、反编译、PDB、参考张量或 WAV，不打印环境授权。Ghidra/JDK 仅供本机静态研究，不属于生产依赖。

词典 probe 分别对中英文执行原函数抽样，比较全部发音/词性/属性记录；LTS probe 覆盖普通词、生造词、大小写及最长输入，并记录 Wine CRT 的 SHA-256。两项不读取授权，内部地址调用前检查 embedded.tts.dll 指纹。当前 5554/2563 次对照一致仍不代表上层分词、候选选择或完整韵律一致。

真实 CPU 验证可临时禁用兼容 G2P 可执行文件（仍须在环境提供授权）：

```sh
TTS_CPU_ESPEAK=/missing-espeak-native-validation npm --prefix /mnt/AASC run test:tts-cpu:real
```

原目录若无 EnUS 资源，这个特定验证会失败；普通兼容模式仍按部署环境使用 eSpeak。不要将原资源提取为词条 JSON 后提交。

分词 probe 覆盖 800 输入的标签及词列表、全部 65,536 UTF16 字符分类；音节化 probe 覆盖 2575 音素序列（含 519 个原 LTS 输出）。分词独立模块已实现，尚未接入服务，不能把语言词界直接当韵律词界。TN 有限状态网络、词性发音选择、完整韵律和真实 Wine 语速仍未恢复。

新增显式命令 `npm run probe:dll-tn-network`，核对本机 ZhCN/EnUS 网络各8张表、3个池及全部规则的首字符预筛，报告留在 `.cache/dll-tn-network-*`。`filterCases` 是局部预筛判断次数，不是成功规范化的文本数；`elapsedMs` 仅表示两种网络解析加载耗时，不含 Wine 启动、摘要或完整匹配。普通测试使用人工小网络，无 Wine 或模型依赖。TN 模块还没有进入服务，不能用它直接合成或替代现有规范化器。


`probe:dll-tn-network` 现在同时对照子规则转移、域过滤和普通字面匹配；`unsupportedStates` 明确列出未实现的词汇上下文状态（本机EnUS为2），不记为成功。新增：

```sh
npm run probe:dll-tn-prefix
```

该命令只核对中文普通输入、mode=2、sp:default的前缀存在性和UTF16消费长度，不输出或验证最终规范化读法。556样本含短数字/日期/混合文本、确定性随机输入和最长1024 UTF16边界；长输入匹配到数字前缀不代表整句被正常转换。`elapsedMs` 为独立识别总耗时，不含Wine启动；结果在 `.cache/dll-tn-prefix-*`，不提交。识别器设有状态/步骤限制，明确拒绝超预算和不支持分支；没有重建原同分森林/输出树/脚本或证明原预算行为一致。

本轮普通自测为Python25与Node46项；根目录 `npm run test:tts-cpu` 另验证HTTP/任务16项。服务、实际合成和人工音质未因该研究模块重新验收，Wine仍为默认。


新增 `npm run probe:dll-tn-output`：对两份语言网络的所有组，以三种普通输入检查原0x1c0000输出候选、叶文本、代价、停顿、跨度及属性，共213483次；另对全部65536 UTF16空白分类核对。该探针不证明完整规则树、属性继承或脚本行为等价。报告 `.cache/dll-tn-output-*`，原资源和结果仅留本机。

`probe:dll-tn-prefix` 现在额外保留独立同分来源图，并比较候选文本集合。原函数内部可能执行脚本，探针读取其结果图并排除cost=ffff的禁用/原文回退项；独立侧尚未执行脚本，产生差异必须失败。采用32文本分批、原图最多60000节点和16MiB输出限制。集合比较不验证顺序、树结构、属性继承或最终整句读法。独立投影限制256候选、512深度、200000步骤和8192输出UTF16长度；循环或超预算明确失败，不截断后报成功。

普通自测本阶段增加9项（来源图2、输出组3、候选投影4）：Python25、Node55，以及根HTTP/任务16，共96项。服务不导入这些研究模块；本轮没有新增实际音频、听感或生产质量验收。

当前验收边界：前缀范围556/556一致，候选集合481/556一致，75项仍多出候选。因此增强后的 `probe:dll-tn-prefix` 当前会退出1，这是仍待修复的原森林剪枝/排序/脚本差异，不应改为忽略差异或算全部通过。`probe:dll-tn-output`及96项普通回归通过。

## 人工 TN 森林剪枝对照

运行 `npm run probe:dll-tn-forest`，使用固定版本原DLL，在隔离Wine进程中对人工DAG调用1519b4；不需要模型或授权。193组共享图逐节点比较排序后的children和active。报告只写忽略的`.cache/dll-tn-forest-*`，任何差异返回非零。

独立运行模块`native_tn_forest.mjs`不调用Wine/SDK；本探针只验证剪枝，不代表真实文本森林、脚本和完整规范化通过。当前真实候选集合仍75/556差异，继续保持Wine默认。

### 真实 TN 森林及 POS 规则对照

在独立项目目录运行：

```sh
npm run probe:dll-tn-stages
npm run probe:dll-tn-english
npm run probe:dll-pos-context
npm run probe:dll-pos-lexical
```

所有命令仅用于显式 Wine 隔离参考，验证固定原 DLL SHA-256；英文探针另校验 CRT SHA-256 和全部 65536 个字符分类。报告保存在 `.cache/`，不可提交。stages 对照原森林前后形状、共享引用、剪枝和输出字段/首结果；POS 构造人工词链并使用本机资源规则验证转换。单模块通过不能说明完整前端或服务已等价。

`npm run probe:dll-pos-definitions` 验证两种语言全部属性解码/词性父链；`npm run probe:dll-pos-tagger` 验证规则式CPosTagger串联的tag/kind。两者不调用声学模型、不读取授权；报告仅保存在本机。英文RNN路径不属于该规则式入口。

`npm run probe:dll-pos-candidates` 直接对照原词典查询和1ef984候选准备，覆盖词典命中/未命中、多读音和具体/基础词性；跨语言映射不包含在此探针中。

`npm run probe:dll-pronunciations`：显式Wine隔离参考，比较1071个中英文词的全部发音候选结构与所有属性ID的175020选择结果；报告仅写忽略目录，不在独立运行时调用DLL。

`npm run probe:dll-pos-words`核对同语言规则式词序列组合，报告明确标记rule-based，不将英文结果当作RNN验收。

`npm run probe:dll-rnn-pos`验证原英文词库、CRT小写、神经标签及softmax前得分；`npm run probe:dll-rnn-pos-words`验证原22b0a0整词序列到发音。均为显式隔离参考，资源/音频/捕获/反编译文件只留本机忽略目录，独立推理不调用Wine。

`npm run probe:dll-yi-bu`：显式隔离Wine验证一/不变调7774例和65536码元大小写分类，仅日志与报告进入.cache；CPU服务不加载DLL。

`npm run probe:dll-rnn-polyphony`：隔离验证原中文RNN词库、269序列逐帧得分/概率和900候选门槛；资源只在内存和本机.cache中使用。`npm run probe:dll-rnn-pos`验证共享核心的英文回归。

`npm run probe:dll-crf-models` 显式读取本机中英文CRF资源，并启动隔离Wine参考比较标签、抽样特征和单/双项评分。`npm run probe:dll-crf-context` 对照原真实词对象的字符窗口及上下文模板，折叠属性已改为独立实现并逐词比较。`npm run probe:dll-crf-case` 比较原大小写归一化的全部非NUL BMP码元和补充平面，共1114111项；不覆盖缩写拆分、专名选择或整句韵律。普通自测不依赖Wine。

`probe:dll-crf-models` 现同时对照100模型各128组单词解码（标签及置信度）；`probe:dll-crf-context` 经原12823c验证真实整词链边界。`probe:dll-crf-select` 验证概率门槛与转换前名称，最终音素转换器故意返回失败以观察调用，不能当成真实发音回填验收。`probe:dll-rnn-polyphony-input` 验证原12c80c语言展开、词类型过滤及CRT大写，与词对象Unicode大写单独验证。

`npm run probe:dll-phones` 验证原语言音素名称转换；`npm run probe:dll-phone-writeback` 使用真实词对象及原音素转换器验证候选写回；`npm run probe:dll-polyphony-scopes` 验证无专属映射作用域。`probe:dll-crf-context` 进一步串联真实单词解码和写回，这些局部探针不代表整句韵律或服务替代验收。

本机正式模型服务可使用 `npm run test:tts-cpu:real` 验证既有HTTP链和故障恢复，`npm run benchmark:tts-cpu` 在隔离端口对照两种引擎。两者需事先通过环境提供授权；报告和音频仅保留忽略目录，不输出授权。通过这些检查不等于任意文本发音及韵律一致。

`npm run capture:reference` 在原合成结束后等待代理提交编码器运行和保存计数，握手超时或清单校验失败则采集失败；清单只含计数，不含授权或音频。`npm run compare:reference -- <参考清单> <模型目录> [报告] --require-complete` 严格核对结束清单、音素和每次编码器调用的分句；不连续的运行号、多个编码器会话和采集触及第十次会报错。旧代理没有结束清单，普通模式可读但标记完整性未验证；严格模式拒绝旧参考。

`npm run capture:dll-fst-ner` 使用隔离Wine对照本机中文白名单FST容器、属性、符号索引、282208条图转移的分类/标签/目标/标志，以及739组输入的匹配跨度；无需授权或声学模型。报告只保存在 `.cache/dll-fst-ner-*`，不保存完整属性树、符号表或状态图。这不代表完整词链或全句韵律已经通过。

`npm run probe:dll-span-merge` 与 `npm run probe:dll-word-spans` 分别对照原候选合并和普通词范围裁剪，均使用人工数据、固定DLL指纹及隔离Wine，无需模型或授权。

`npm run probe:dll-ne-boundary` 在隔离Wine直接调用原特殊识别字符谓词，对照全部65536个UTF16码元，无需模型或授权；它不验证特殊类别的搜索和输出过滤。

`npm run probe:dll-ne-advance` 在隔离Wine对照人工普通UTF16输入带的零消费推进；测试涵盖代理项、空格、控制字符及16位位置回绕，不使用模型或授权。

`npm run probe:dll-normalizer-digit` 对照原规范化数字回退谓词的全部UTF16码元和混合序列；不使用模型或授权，不代表完整规范化已通过。

执行 `npm run capture:normalizer-reference`，再用 `npm run compare:normalizer-reference -- <参考目录>` 对照人工实体的无额外属性作用域回退及输出词。参考复用隔离Wine的原模型和现有授权，结果、张量和音频仅存 `.cache`；不验证结构化输入、属性约束或完整韵律。

使用 `AASC_TTS_TEXT='2026年12月5日，有123个苹果。' npm run capture:normalizer-trace`，再执行 `npm run compare:normalizer-trace -- <参考目录>`，可比较真实句中原规范化器的逐次无属性调用。工具同时核对编码器和规范化追踪结束计数；带额外属性、缺失记录或写入失败会拒绝比较。

`npm run probe:dll-tn-detector-prefix` 用本机中文语言包与隔离Wine对照特殊识别模式的前缀范围，包含规则掩码；不使用声学模型或授权，也不代表完整实体扫描已通过。

执行 `npm run capture:ne-reference` 后，将输出的目录传给 `npm run compare:ne-reference -- <参考目录>`，可对照人工输入的特殊实体首命中范围、类别和POS标签。采集复用隔离Wine的已初始化原检测器和现有模型/授权，参考、张量和音频只存 `.cache`；比较不验证其他实体属性、连续实体或韵律。

`npm run probe:dll-ne-attributes` 对照原特殊模式输出对象的属性对；其采样范围不代表所有属性继承或上下文规则。

需要检查单条原始词列表时，执行 `AASC_TTS_TEXT='今天天气很好，欢迎来到这里。' npm run capture:word-chain`，再将采集输出的目录传给 `npm run compare:word-chain -- <参考目录>`。采集沿现有Wine参考路径加载模型和授权，授权不写日志；词列表、模型张量和音频只留本机忽略目录。比较使用原采集的规范化文本及独立模型分词/白名单，仅在原追踪没有其他识别器类别、采集清单完整且仅一段词列表时适用，不验证文本规范化及韵律。

需要同时验证普通输入的特殊实体时，在比较命令末尾追加 `--entities`；此模式比较实体词文本与类别，不比较实体标签、其他识别器或韵律。

追加 `--tags` 会启用实体模式并同时比较初始POS标签；必须重新采集包含标签的原词链，旧参考会被严格拒绝。该比较不验证后续上下文词性或韵律。

POSTWORDBREAKER资源比较（仅本机授权数据与Wine隔离参考）：

```sh
npm run capture:post-wordbreaker
npm run compare:post-wordbreaker -- .cache/reference-<采集目录后缀>
```

采集器核对固定DLL、完成计数及表内容完整性；比较器逐排名核对替换字符串。追踪只放 `.cache/`，不能提交；结果不表示模板匹配或韵律完整。

逐调用检查原已选中的精确匹配及词中前缀：

```sh
AASC_TTS_TEXT='中国人民银行你好' npm run capture:post-wordbreaker-match
npm run compare:post-wordbreaker-match -- .cache/reference-<采集目录后缀>
```

比较结果中的 `unverifiedOther` 明确表示尚未核验的调用；不能将其作为模板、上下文或词链等价的证据。

批量比较本机单星模板Trie：

```sh
npm run capture:post-template
npm run compare:post-template -- .cache/reference-<采集目录后缀>
```

样本从本机授权词序在忽略缓存中生成；采集和比较均需枚举资源；本机单独测得模板准备三次约157/86/64毫秒。支持含星号输入；多星模板资源及词链上下文尚未支持。

验证后分词词对象检查：

```sh
npm run capture:post-validation
npm run compare:post-validation -- .cache/reference-<采集目录后缀>
```

该隔离参考暂改并恢复原对象字段，只使用人工样本；比较仅涵盖对象检查，不表示完整候选或改写行为。

验证后分词候选组合：

```sh
npm run capture:post-rule
npm run compare:post-rule -- .cache/reference-<采集目录后缀>
```

参考输入由本机授权模板生成，仅保存在忽略缓存；探针暂改并恢复词对象。结果仅核验候选及捕获，不代表词链替换或整句质量。

验证后分词词链替换：

```sh
npm run capture:post-rewrite
AASC_POST_REWRITE_INDEX=0 npm run capture:post-rewrite
AASC_POST_REWRITE_INDEX=8 npm run capture:post-rewrite
npm run compare:post-rewrite -- .cache/reference-<采集目录后缀>
```

编号0–7生成多词样本，8–15生成通配样本；合成样本仅作词链对照，不用于音频等价结论。只验证文本、类型、标签、属性标记及来源位置，不表示其他词对象字段或完整前端一致。

同次验证原已规范化文本至后分词词链：

```sh
npm run capture:word-pipeline
npm run compare:word-pipeline -- .cache/reference-<采集目录后缀>
```

两种追踪各有结束计数；比较使用原首词位置作为基准，明确要求其他识别器未命中。此流程不验证原文本前置转换或完整韵律。

同次验证已规范化输入到韵律入口词文本：

```sh
npm run capture:prosody-pipeline
npm run compare:prosody-pipeline -- .cache/reference-<采集目录后缀>
```

初始词、后分词、规范化和韵律入口分别核验完成计数；允许明确记录的零次规范化调用。仅验证无额外属性的已覆盖范围，不代表停顿、音素或语速等价。

原输入前置映射与普通请求至韵律入口验证：

```sh
npm run capture:input-prepare
npm run compare:input-prepare -- .cache/reference-<采集目录后缀>
npm run capture:raw-prosody-pipeline
npm run compare:raw-prosody-pipeline -- .cache/reference-<采集目录后缀>
```

仅支持本机无额外映射、请求与XML文本一致的单段普通输入；探针与捕获仅保留忽略缓存。结果不代表音素、停顿或语速等价。

隔离验证停顿时长选择（不表示完整韵律等价）：

```sh
npm run capture:silence-duration
npm run compare:silence-duration -- .cache/reference-<采集目录后缀>
```

参考内容仅存本地忽略缓存；研究模块不用于服务。

受控词对象前词查找隔离验证：

```sh
npm run capture:previous-word
npm run compare:previous-word -- .cache/reference-<采集目录后缀>
```

对照输入的文本是受控虚方法返回值，并非完整原词对象或韵律。

受控中间标点状态转换参考：

```sh
npm run capture:punctuation-break
npm run compare:punctuation-break -- .cache/reference-<采集目录后缀>
```

仅验证受控虚方法和非空ASCII属性、配置；不表示原上层标点分类或韵律已完整。

原标点阶段词链前后对照：

```sh
npm run capture:punctuation-chain
npm run compare:punctuation-chain -- .cache/reference-<采集目录后缀>
```

只支持显式核验的空配置表、句子类型0/1和普通句末模式；仅比较采集的11个词字段。

原静音动作追踪（只覆盖已进入原时长函数的词）：

```sh
npm run capture:silence-action
npm run compare:silence-action -- .cache/reference-<采集目录后缀>
```

当前真实样本未触发已有标记更新或特殊后续节点；结果不表示完整韵律等价。

验证已有标记的人工重复参考：

```sh
npm run capture:silence-action-repeat
npm run compare:silence-action -- .cache/reference-<采集目录后缀>
```

该模式暂改并恢复已有时长及重新处理标志；追踪会标记 `repeat`。新增模式字段前的旧静音动作参考需重新采集。

验证特殊后续节点的人工参考：

```sh
npm run capture:silence-action-special
npm run compare:silence-action -- .cache/reference-<采集目录后缀>
```

该模式暂构造并恢复原词字段，追踪标记 `special`；不代表已实现原特殊节点的生成。

同次原最终静音词链与时长事件对照：

```sh
npm run capture:silence-full
npm run compare:silence-full -- .cache/reference-<采集目录后缀>
```

仅覆盖阶段前无既有标记的受限词链；时长调用事件来自原DLL，不表示其上游选择已独立复刻。

静音词链对照现同时检查原候选前置条件及新词的语言、读音指针和可跳过状态；旧格式参考缺字段，需重新采集。遇其他上下文造成调用序列不同将拒绝比较。

静音词链对照已改为从阶段入口词字段和调用入口配置独立生成时长事件，再与原事件及词链核对；仅接受一次内部调用且阶段前无既有链接。旧参考需重新采集。

同次标点、句尾、边界和静音词链对照：

```sh
npm run capture:punctuation-silence
npm run compare:punctuation-silence -- .cache/reference-<采集目录后缀>
```

部分引号范围会触发尚未复刻的原标记阶段，比较会明确拒绝；其余词字段和配置依赖原参考。阶段格式新增锁等字段，旧追踪需重采。

引号范围阶段单独对照：

```sh
npm run capture:quote-chain
npm run compare:quote-chain -- .cache/reference-<采集目录后缀>
```

`capture:punctuation-silence` 已纳入该阶段；范围和音节数来自原入口，旧跨阶段追踪需重采。

引号阶段现在从本地模型的音素定义读取全部分隔属性，并用原入口音素码独立计数；比较脚本可选第三个参数指定模型目录。旧引号/跨阶段参考缺音素码，需重新采集。

范围构造人工与真实词链对照：

```sh
npm run capture:quote-ranges-probe
npm run compare:quote-ranges-probe -- .cache/reference-<采集目录后缀>
npm run capture:quote-ranges-trace
npm run compare:quote-ranges-trace -- .cache/reference-<采集目录后缀>
```

真实对照从本地模型读取符号表；跨阶段对照已独立构造范围，旧参考需重采。

前词选择受控探针及真实类别上下文对照：

```sh
npm run capture:kind-prior-probe
npm run compare:kind-prior-probe -- .cache/reference-<采集目录后缀>
npm run capture:kind-context-trace
npm run compare:kind-context-trace -- .cache/reference-<采集目录后缀>
```

真实类别追踪需要包含辅助跳过标志的新版采集；旧参考需重采，词字段仍来自原对象。

同一新版 `capture:kind-prior-probe` 还采集原辅助跳过受控输入，可用 `npm run compare:kind-visibility-probe -- .cache/reference-<采集目录后缀>` 检查；真实类别追踪新增入口字段，旧追踪需重采。

新版 `capture:kind-prior-probe` 同时生成句段后续词人工样本，使用 `npm run compare:kind-following-probe -- .cache/reference-<采集目录后缀>` 验证；旧人工参考缺少该文件，需重新采集。

类别追踪现采集属性0至20，二级邻词与规则资源末槽常量分别验证；旧类别追踪缺少属性19/20，需要重采。

新版中文 `capture:kind-rules-probe` 同时生成受控分类写回样本，可执行 `npm run compare:kind-writeback-probe -- .cache/reference-<采集目录后缀>`；旧人工参考及旧类别追踪分别缺写回样本和调用后词状态，需重采。

新版 `capture:kind-rules-probe` 和 `capture:kind-rules-en` 均生成写回参考，比较脚本按资源模式自动选择中文或英文；旧写回样本缺资源大小与扩展类别，须重采。英文只在隔离进程使用本地资源内存视图。

对包含调用后词状态的新版类别参考，执行 `npm run compare:kind-sentence-trace -- .cache/reference-<采集目录后缀>` 检查受限连续分类。该对照从原词链初态和原拆段开始，组词或非空来源入口会被拒绝。

`npm run capture:kind-raw-pipeline` 同次采集原请求至类别分类；`npm run compare:kind-raw-pipeline -- .cache/reference-<采集目录后缀>` 对照原拆段下的中文链路及文本未变的实体属性，来源起点按原工作者SSML模板、完整音色名及语速计算。段边界仍由原参考提供，文本变化或拆词实体、非中文输入等未覆盖。

可运行 `npm run probe:dll-sentence-space` 在隔离 Wine 进程中逐码元校验句子空白谓词；此命令不读取模型和授权，不能代表完整拆段。

`npm run capture:sentence-break-probe` 生成受控句子短文本参考，`npm run compare:sentence-break-probe -- .cache/reference-<采集目录后缀>` 核验外层投影；内部扫描偏移和标志仍来自原参考，不能视为独立拆段验收。

新版短句探针同时采集词元事件，执行 `npm run compare:sentence-token-trace -- .cache/reference-<采集目录后缀>` 验证输入、切片、光标及结束计数；旧参考缺少事件文件需重采。此命令还对单字汉字、适用末尾词元与EOF逐项比较，并统计其他未覆盖事件；扩展样本前的旧参考需要重采。

可运行 `npm run probe:dll-sentence-token` 对原末尾标点及EOF进行隔离直接对照；未覆盖其他词元。

可运行 `npm run probe:dll-sentence-emoticon` 对ASCII、常用汉字、全角字母数字及指定中文标点的表情预识别对照原函数；新版词元追踪会验证受限中英混合上下文中的表情分支，旧样本参考需重采。

可运行 `npm run probe:dll-sentence-special` 对人工ASCII特殊词表直接核对原函数；此参考不加载实际语言资源，不代表完整词元。

新版 `capture:sentence-break-probe` 同时记录原中文特殊词表摘要和索引结果；`npm run compare:sentence-special-model -- .cache/reference-<采集目录后缀>` 仅从本机模型内存解析词表并验证，非ASCII查询仍未覆盖。旧参考缺少该结果需重采。

`capture:case-pronunciation-trace` 同时记录真实拼读、模式分发及词映射前后状态；人工 `capture:spellout-probe` 会跳过真实拼读钩子，防止其 65558 次人工调用污染追踪。研究编码器支持已对照的受限单字母与双大写路径，混语命中时仅委托受限混语编码器，未覆盖项拒绝；`compare:english-word-encoder` 需要完整的同次跨语言映射参考。以上均不代表完整英文、原韵律或生产验收。

用 `AASC_TTS_TEXT=W npm run capture:mixlingual-probe` 生成隔离参考，再执行 `npm run compare:mixlingual-probe -- <参考目录>`，可核对混语词典的 2756 个单/双字母大小写查询；捕获文件仅保留在本机忽略目录。需要已安装的 `ZhCN.mixlingual.dat`，不复制或提交词典；该探针不代表混语声学输入或服务可用。

`capture:case-quote-pipeline` 在同次隔离请求中采集混语查询及韵律词对象，可用 `compare:mixlingual-encoder` 将同一个参考目录传入两个目录参数验证编码器；`compare:mixlingual-batch` 接收混语探针目录和本机批量参考清单，严格重建并核验受限样本全集。`capture:encoder-callsite` 只记录编码器调用模块与有限相对栈地址，不改变模型输入。

`compare:mixlingual-batch` 可用 `--standalone` 仅核验独立混语编码器，默认还验证英文单词研究入口。已同次对照原探针中 212 个单、双 ASCII 字母大小写命中；类别词链已对同一 212 项逐一核验分词、21 项上下文、写回、发音和编码器输入。以上均为默认语速的研究结果，不代表整句或服务等价。

`native_rate.py` 是独立语速研究封装，要求本机 `libsonic`，支持受限单段或由调用者显式提供段界的多段 WAV；缺库时报错。原短文本 36 个和按原参考段界切分的长文本 3 个完整 WAV 对照一致。段界仍需独立生成，本模块尚未接入服务。

`npm run compare:kind-raw-pipeline -- <同次参考目录> --english-segment` 在原拆段下比较受限英文多词段的输入、词链、分类及上下文；不检查独立断句、发音或韵律。

`capture:case-kind-quote-pipeline` 在一个隔离参考中同时记录输入、词链、类别、混语查询和原词对象；`compare:cross-word-pipeline -- <参考目录>` 对受限多候选普通词核验独立词性、源发音与后端码，`compare:two-english-words -- <参考目录>` 额外核验受限双词编码器及速度张量。覆盖范围外输入拒绝或跳过，不代表整句和服务等价。

`compare:english-phrase -- <同次参考目录>` 核验受限 2–6 英文普通词及受限两词标点的词链、源发音、后端码和编码器输入；双词旧入口仍拒绝标点。仅覆盖已声明语法，不代表独立断句、任意文本或服务等价。

`compare:cross-word-pipeline -- <参考目录> --include-special` 还核验已支持的混语、拼读和大小写回退；`compare:english-phrase` 自动启用此核验。未知长混语及未支持缩写仍拒绝，绝不把跳过当作成功发音。

研究性英文单词入口接受1–127个ASCII字母和默认语速。原混语优先，单/双字母拼读优先级保留；普通词典多候选不再按全大写限制，沿独立中文上下文选择；未登录词依原复合词、大小写网络及拼读/LTS后备优先级处理，未覆盖的网络分支继续拒绝。

使用 `AASC_TTS_TEXT=OpenAI npm run capture:spellout-decision` 生成隔离原判定探针参考，再用 `npm run compare:spellout-decision -- <参考目录>` 比较 8582 个受限大写词判定；模型资源及捕获只保存在本机。该判定尚未连入服务或完整英文发音。

使用 `AASC_TTS_TEXT=helloworld npm run capture:compound-kind-quote-pipeline` 记录同次复合词入口、片段及有界候选检查，再用 `npm run compare:compound-context -- <参考目录>` 校验方法地址、状态、片段发音调用和候选输入。参考只存本机；此工具不表示独立复合词分解已实现。

新版候选隔离参考同时校验语言、最长查词长度和提供器链的模块内方法偏移；比较器兼容早期无此元数据的参考。链方法不代表实际命中，不能用来判断未知词发音。

`npm run compare:compound-provider -- <同次参考目录>` 校验第一提供器的受限逐词查询；缺少新版逐查询参考或遇到未知状态会失败，第二提供器仅统计。`npm run probe:dll-english-suffix` 在隔离 Wine 进程对照原词尾函数，独立模块本身不依赖 Wine；结果不代表完整形态处理或搜索。

新版候选参考还记录显式长度的词根查询；比较器按不同函数的返回约定统计词根，不将词典存在当作原词根查询成功。某些输入未经过原复合词提供器时不会生成完整的该路径参考。

`npm run probe:dll-pronunciation-selector` 在隔离 Wine 进程使用人工规则对照原发音筛选，覆盖重复、重叠、大小写和严格阈值；`npm run compare:compound-selector -- <同次参考目录>` 对照实际词典发音筛选。独立筛选器仅从现有 EnUS 音素定义加载分类，静态规则按原初始化复刻，不读取参考快照。

`npm run compare:compound-stems -- <新版同次参考目录>` 核验受限小写英语词根的查询、筛选和最终保留发音/词性编号；旧参考缺少保留链时不能通过成功词根验收。该工具不代表完整词形变换、复合词搜索或主服务器已可替换 Wine。

`npm run compare:compound-morphology-rules -- <新版同次参考目录>` 核验32类 EnUS 静态词形规则经本机定义转换后的编号、标志与词性转换；`npm run compare:compound-morphology-trace -- <新版同次参考目录>` 核验原完整词形调用的输入、返回及输出链完整性。后者只验证原调用关联；独立状态机应另用 `compare:compound-morphology` 核验。

`npm run compare:compound-apply -- <新版同次参考目录>` 比较有界规则应用的输入、输出、属性转换和回退，支持已对照的全部32类及多规则序列。成功只代表该组件，不代表独立请求已能生成正确规则序列。

`npm run compare:compound-scores -- <同次参考目录>` 从本机授权语言容器在内存读取复合词评分，与原评分及已评分候选门限逐项比较；无评分事件或未覆盖输入会拒绝，尚不代表完整搜索或服务可用。

`npm run compare:two-han-words -- <同次参考目录>` 比较受限中文双词的独立词链、发音和编码器输入；前词末尾第三声仅接受两个无实体双字词等受限条件，其他未覆盖输入会拒绝。实际 CPU 音频仍与原版存在时长及数值差异，不代表生产可用。

`compare:han-word-encoder` 和 `compare:two-han-words` 支持经过独立白名单识别、原样规范化且只有一个词典候选的受限实体；其他实体或被改写的实体仍拒绝。额外使用 `compare:kind-raw-pipeline -- <同次参考目录> --independent --pronunciations` 验证原词链和发音。

用 `AASC_TTS_TEXT='友好旅行' npm run capture:tone-kind-quote-pipeline` 在隔离参考进程中记录原第三声调用，并通过 `npm run compare:tone-group -- <参考目录>` 验证独立状态机。附加 `--quote-single-group` 可对符合受限单组假设的中文参考核对原韵律词音节数；不支持该假设的输入会拒绝，结果不代表完整韵律已恢复。

`npm run probe:dll-english-inflections` 在无授权/声学模型的隔离进程直接核验末有效音素和S/D追加；`probe:dll-compound-apply` 以人工词性转换核验全部32类规则、多根和多规则组合。独立模块不运行Wine或DLL。

`npm run probe:dll-english-morphology` 保留原词形状态机和拼写助手，仅替换词根提供器构造第N次命中、未命中和错误，比较完整查询词序与候选。`npm run compare:compound-morphology -- <新版同次参考目录>` 则使用独立本机词典核验实际请求中的词形状态、查询顺序、规则链和最终音素/属性；仍限定127字符、16条规则、小写ASCII词根和已加载的本机资源，外层复合词搜索和服务未放行。

`probe:dll-compound-candidate` 用人工查词、排除/词尾表及评分对照原缓存和模式，`compare:compound-candidate -- <同次参考目录>` 额外核验实际提供器优先级及缓存评分。`probe:dll-compound-split` 核验原分割点优先级、乘积分数和短段回退；`probe:dll-compound-search` 核验人工候选下的完整原始片段搜索及缓存重置。

`compare:compound-search -- <同次参考目录>` 独立生成单个受限EnUS请求的全部候选调用次序，比较文本、模式、缓存、评分和提供器；原始搜索片段尚未经过原入口、短段合并和最终验证，不用这些原始片段生成生产发音。原最终分解的 `compare:compound-context` 仍只验证原链关联。

`probe:dll-compound-segment` 以人工片段对照原入口、相邻短段合并和最终查词/评分，覆盖最终评分等于门限的分支；`compare:compound-segment -- <同次参考目录>` 从独立资源执行搜索和外围链，对照原最终分解状态、片段及全部候选。当前仅接受默认EnUS的有界ASCII入口；未处理结果不得用于部分发音，生产默认仍为Wine。

新版 `capture:compound-kind-quote-pipeline` 通过case事件15记录原片段组合、筛选/追加方法及成功输出；`compare:compound-pronouncer -- <同次参考目录>` 核验独立单候选词典片段和组合。`probe:dll-compound-pronouncer` 注入人工发音和筛选，保留原计数与追加，测试失败顺序及特殊音素标记。

`compare:english-word-encoder -- <同次参考目录> --compound` 使用事件15核验独立原始组合，再核验最终原词对象、编码器及语速张量。当前覆盖有界小写、Titlecase及全大写未登录复合词，片段沿原模式1词典/词形查询选候选0；组合后的无效音节串会按原条件整词重切。组合溢出兼容仍拒绝，未接正式TTS服务。

研究单词编码器现支持小写与首字母大写未登录词的独立复合词/LTS后备，以及大小写网络中无词典候选片段的原始LTS。精确未命中才继续后备，部分匹配和未覆盖标记继续拒绝；普通多候选/词形片段按原模式7处理；按原验证器保留合法音节串；无效串才整词重切。`compare:english-word-encoder -- <同次参考目录> --source-trace` 使用原事件8核验源/后端码及既有词对象/声学张量，不要求单独的跨语言映射探针。

复合词片段的模式1已独立恢复普通词典/词形查询后的索引0选择；仅此固定模式支持多候选首选，不能推广到普通上下文词。`probe:dll-compound-fragment` 使用人工虚表核验原控制流，实际文本仍由 `compare:compound-pronouncer`、`compare:english-word-encoder -- <参考目录> --compound` 和 `--source-trace` 逐阶段验收。原始组合音素与最终声学输入可能不同。

大小写普通片段的原模式7与整词上下文选择分开：模式7先词典/词形候选0，非负空输出才原始LTS；裸单字母优先模式3原表，显式发音注解按原转换器。`compare:case-pronouncer` 只验收实际进入该路径的参考，普通词典直接命中而无大小写调用的品牌词不能计作大小写覆盖。混语委托使用事件11属性80及最终词对象/声学输入对照；`source-trace` 已自动区分普通英语和混语来源。

中文上下文发音新增分层对照（晓晓、默认语速、受限普通词链）：

```sh
AASC_TTS_TEXT='地道' npm run capture:case-kind-quote-pipeline
npm run compare:pronunciation-rules -- .cache/reference-实际目录
npm run compare:han-word-encoder -- .cache/reference-实际目录
AASC_TTS_TEXT='只' npm run capture:case-kind-quote-pipeline
npm run compare:single-han-encoder -- .cache/reference-实际目录
```

`compare:pronunciation-rules` 独立从请求文本构造词链，再严格比较原初始POS、FCS实际属性查询次序/值、来源13规则覆盖、来源22 CRF覆盖和最终后端音素；采集数据仅作对照，不传给运行时求值。使用本地原FCS资源（635键/12984规则），不提交规则内容。事件16/17/18/19分别观察精确选音/首候选/词发音写回/实际FCS属性，严格核验结束清单，不把零调用计作分支成功。

单字/单词研究编码器改为精确POS初选后使用FCS/CRF最终音素，覆盖MM轻声及原第三声。未覆盖FCS属性、实体scope、数字/一不/重复字等仍拒绝。RNN正阈值词不能转普通CRF；当前仅在独立RNN验证不写回时保留原音素，有效候选会明确返回整句回填未覆盖（如当前“难、乐”），不静默给出旧读音。原完整RNN核心仍保留，后续继续接通回填。

本阶段28请求/48词通过103次FCS属性、18次规则覆盖及6次CRF覆盖对照；16个中文单字/单词的后端和声学/速度张量一致。8个正式模型CPU样本均与Wine同长，相关0.98951–0.99999969、无削波，串行重放一致；52–85ms仅为声学推理耗时，不包含前端/资源加载。该结果不消除其他词已存在的300/600采样或同长波形差异，完整前端与生产验收仍未完成，Wine仍默认。

### 2026-12-06 普通单句与原语速

CPU实验服务已将普通中文标点、普通ASCII英文单句以及数字普通单句接到同一个可取消原上下文线程，限127码元；支持范围由独立来源及状态校验约束。数字输入使用原TN和规范化来源，不能把规范化后的词重新当作原文分词。未覆盖的实体注解、缩写标点、非ASCII英文、复杂混语与结构化语法仍需继续恢复。

语速依赖系统`libsonic`，服务在ready前检查必要函数，每文本段使用独立Sonic流及原21档float32比例/quality1，随后拼接PCM。参考工具保留在隔离Wine环境，运行时不调用DLL。

```sh
AASC_TTS_TEXT='很难，行不行？' npm run capture:full-frontend
npm run compare:han-context-encoder -- <同次参考目录>
npm run compare:default-prosody -- <同次参考目录>
AASC_TTS_TEXT='今天是2026年12月5日。' npm run capture:full-frontend
npm run compare:kind-raw-pipeline -- <同次参考目录> --normalized-segment
npm run compare:han-context-encoder -- <同次参考目录> --normalized
npm run compare:default-prosody -- <同次参考目录> --normalized
AASC_TTS_TEXT='Read the record and record the result.' npm run capture:full-frontend
npm run compare:english-phrase -- <同次参考目录>
npm run compare:native-rate -- <本机参考清单JSON>
```

组合参考对纯英文允许中文第三声零调用，但完整性计数、残留文件和其他阶段仍严格核验；含汉字输入继续要求第三声调用。规范化调用点仅保存模块内RVA，用于阅读原写回函数。所有参考/模型/授权/音频只保留忽略缓存。完整默认韵律或模型输入一致不等于波形等价，Wine仍默认。

### 普通混语与真实词性链

普通混语和词内缩合也已进入同一CPU实验线程；不含内部句界且不超过127码元。原文整链POS先于规范化组POS，保留原来源和默认韵律。完整独立断句、非ASCII英文、缩写点、未知连字符词、结构化语法及其他混语状态继续恢复。

```sh
AASC_TTS_TEXT='I bought 12 apples for $3.50.' npm run capture:full-frontend
npm run compare:mixed-context-encoder -- <同次参考目录>
npm run compare:kind-raw-pipeline -- <同次参考目录> --mixed-segment
```

组合采集新增真实229940入口/出口（事件23/24），严格比较每次完整词性链，而不是只看最终标签；同时核验FCS实际属性。英文前词源编号按原当前语言定义查询，即使其属性字符串不同于英文音素名称也保持原行为。新26条严格对照和原150条回归通过；Python31/Node394及63次正式模型服务合成通过。两个正确英文ASR配置下的CPU/Wine对照文本均识别一致；中文日期/百分数/时间/温度亦完成独立ASR复核。波形数值和整体生产验收仍未完成。

### 原句子字符与词元状态机研究入口

旧字符属性来自公开Unicode3.0文件，不是原DLL私有表或模型。需要复现生成时，先按docs/ref.md获取固定版本并核对生成器记录的摘要：

```sh
npm run prepare:sentence-unicode -- /本机路径/UnicodeData-3.0.0.txt /本机路径/PropList-3.0.0.txt
npm run probe:dll-sentence-character
npm run probe:dll-sentence-emoticon
npm run probe:dll-sentence-special
npm run probe:dll-sentence-machine
```

后三项包含全部非零BMP字符的人工上下文，首项字符探针覆盖65536码元和三个分支值。词元机器当前已核验晓晓实际资源mode0的点号、撇号、缩写和括号状态；复杂外层句界及其他模式继续移植，尚未接服务拆段。不会因某组样本通过而跳过未覆盖分支；模型、授权和参考产物都仅留本机忽略缓存。

真实语言/Unicode/词内专项：

```sh
npm run probe:dll-sentence-abbreviation
npm run probe:dll-sentence-words
npm run capture:sentence-break-probe
npm run compare:sentence-language -- <同次参考目录>
npm run compare:sentence-unicode -- <同次参考目录>
npm run compare:sentence-abbreviation -- <同次参考目录>
npm run compare:sentence-words -- <同次参考目录>
npm run compare:sentence-machine -- <同次参考目录>
```

本阶段Python31/Node420及HTTP10/任务6通过。原旧词元比较器的未覆盖统计仍如实保留，新machine比较器对568417事件及184080词内专项不跳过任何失败。实际Unicode263记录、全BMP及缩写150692项严格通过；不能把这些结果当成外层句界、任意文本或严格音频等价已经完成。

### 原mode0句界的独立研究验收

```sh
npm run capture:sentence-break-probe
npm run compare:sentence-scanner -- <同次参考目录>
npm run compare:sentence-scanner-expanded -- <同次参考目录>
npm run compare:sentence-special-model -- <同次参考目录>
```

全部句界结果及原词元轨迹由独立算法生成，不接收参考输出。当前基线164203条/568417词元及专项214061条连续/reset双路全通过，括号调用前后状态也逐项核验；99特殊词495变体没有Unicode跳过项。scanner实例保留引号和括号历史，reset依原148850清空；500前导空白会保留原内部偏移。Python31/Node428及HTTP10/任务6通过。

这仍是研究入口；原plain/DOM请求生产器、完整混语规范化/韵律和服务拆段继续实施。Wine仍默认，CPU仍experimental，没有构建或发布Offline产物。

### 原plain请求全段对照

`npm run capture:sentence-producer` 保存原实际DOM/接口/游标及最终输入；`npm run capture:full-frontend` 现在同次包含这些记录和既有完整前端追踪。文本通过既有 `AASC_TTS_TEXT` 设置，保留首尾空白和CR/LF，最多1024码元。仅隔离参考使用Windows SDK/Wine；CPU运行时不加载DLL/SDK。

`npm run compare:sentence-producer -- <目录>` 核验独立plain DOM与全部游标；`npm run compare:plain-request-encoder -- <完整参考目录>` 逐段核验来源/POS/韵律、音素及速度。零调用、半文件、缺段或到达声明采集上限均拒绝，不把原失败合成计为通过。其他音色/DOM/非默认分段配置仍在研究。

### 原声学标点和引号范围

`npm run capture:full-frontend` 进一步包含声学映射表、名称表、连续标点消费和自然首静音完整调用。`npm run compare:acoustic-punctuation -- <目录>` 严格比较同次实际有序24项映射、193项声学名称及逐次原结果；旧缺声学名称文件的采集不能算加载器通过。所有资源仍只从既有模型目录读取，不将模型或原输出表提交。

`compare:plain-request-encoder` 新增quote范围/after状态与原首停顿候选/位置核验；后续静音调用仅核对已有身份、新增种类及最终张量，scope明确其位置尚未独立投影。只用带结束清单的同次参考，不能用尾行缺失或多余文件补成通过。
