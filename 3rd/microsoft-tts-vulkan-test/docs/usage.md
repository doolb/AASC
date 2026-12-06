
研究请求文本到范围构造时，可使用 `npm run capture:raw-quote-pipeline` 采集隔离同次参考，再用 `npm run compare:raw-quote-pipeline -- <参考目录>` 进行受限对照。该命令不代表完整韵律或生产可用；弯引号和句首特殊词等尚未覆盖，授权与采集内容留在本机。

普通词文本变换的隔离原函数样本可用 `npm run capture:word-text-probe` 采集，再用 `npm run compare:word-text-probe -- <参考目录>` 校验；该探针只覆盖人工普通词对象，不覆盖完整请求或其他词构造分支。

句首标点样本的范围对照使用同次原韵律入口的空白节点位置；多个空白节点或纯标点拆段当前不支持，不能作为节点已独立生成的证据。

首静音至范围的受限同次参考使用 `npm run capture:initial-quote-pipeline` 和 `npm run compare:initial-quote-pipeline -- <参考目录>`。单独的配置关闭人工参考使用 `capture:initial-silence-disabled` 和 `compare:initial-silence-disabled`；它会在隔离进程中临时改变原配置，不能视作自然合成结果。两种参考都不代表完整独立韵律或生产可用。

特殊标志首词的零起始时长人工参考使用 `npm run capture:initial-silence-zero-start` 和 `npm run compare:initial-silence-zero-start -- <参考目录>`；该隔离探针只临时修改原配置，不代表自然服务行为。

词类别一级键可用 `npm run capture:kind-key-probe` / `npm run compare:kind-key-probe -- <参考目录>` 对照中文自然资源；`capture:kind-key-en` / `compare:kind-key-en` 使用仅在隔离内存创建的英文人工资源视图。两者均不验证上下文规则或最终类别。

受控词类别谓词的原函数参考使用 `npm run capture:kind-predicate-probe`，再用 `npm run compare:kind-predicate-probe -- <参考目录>` 对照。人工样本只覆盖短ASCII及数字，不代表真实上下文或非ASCII大小写已完成。

受控属性的类别规则对照使用 `capture:kind-rules-probe` / `compare:kind-rules-probe`，英文人工资源使用 `capture:kind-rules-en` / `compare:kind-rules-en`，比较命令均在 `--` 后传入参考目录。属性为人工构造，并非真实整句上下文；谓词参考会单独统计非ASCII大小写未覆盖样本。

真实词类别的受限追踪使用 `npm run capture:kind-context-trace` 与 `npm run compare:kind-context-trace -- <参考目录>`。对照只独立生成直接前后词文本，其余上下文属性取自原参考，不能说明完整词链已独立运行。

类别上下文追踪目前还从本地词性定义生成前后词性名称，但输入的词性编号仍取自原词对象；缺少编号字段的旧参考需要重新采集。

类别来源边界人工参考使用 `capture:kind-boundary-probe` / `compare:kind-boundary-probe -- <参考目录>`；真实类别追踪新增来源起点、长度和属性字段，旧参考需重新采集。这些来源字段仍由原词对象提供。

原类别句段起点人工参考使用 `capture:kind-segment-probe` / `compare:kind-segment-probe -- <参考目录>`；真实上下文追踪现独立重建句段词数和文本，但词状态及词组关系仍来自原对象，旧参考需重新采集。

类别上下文对照现可从原词状态和本地词性定义重建句段词/词性串；它依然依赖原词性编号与词组关系，不代表完整独立上下文。

类别上下文对照进一步从原词状态及本地定义生成句段起点文本和词性名称；缺失词性编号会拒绝，词状态与编号尚非独立生成。

句子特殊词资源对照使用 `npm run capture:sentence-break-probe` 采集隔离参考，再用 `npm run compare:sentence-special-model -- <参考目录>` 验证实际资源词元。输出仅报告计数和覆盖范围；此为实验验证，未覆盖完整句子切分。

句子词元对照 `npm run compare:sentence-token-trace -- <参考目录> [模型目录]` 会从本机中文模型目录读取特殊词表并与原对象摘要核对；长字母数字串仅在表情未命中、整段未命中特殊词时使用受限分支。

单普通词独立句界使用 `npm run compare:sentence-break-independent -- <参考目录> [模型目录]` 对照；偏移与标志由独立词元计算，其他句型仍未覆盖。

该独立句界对照现包含受限 ASCII 多词与空格/制表符；也覆盖两个常用汉字起始词之间为一个空格的受限情况；标点、换行及其他中文多词仍未覆盖。

独立句界还覆盖常用汉字起始词后接中文句号或全角感叹号、再接一个普通后词的受限预读；不代表完整多句切分或韵律。

受限独立拆段到类别链可运行 `npm run compare:kind-raw-pipeline -- <参考目录> --independent`；仅覆盖一个常用汉字串，或以中文句号/全角感叹号连接的两个常用汉字串，并受实体规范化及下游已有边界限制。

独立请求到类别链还支持单个常用汉字串末尾带中文句号或全角感叹号；两句且末句带标点等其他形式仍未覆盖。

受限独立请求拆段也支持两句常用汉字串均以中文句号或全角感叹号结尾；更多句子、其他标点和完整合成仍未覆盖。

中文原音素映射可用 `AASC_TTS_TEXT=你好 npm run capture:pron-map-probe` 采集隔离参考，再运行 `npm run compare:pron-map -- <参考目录>`；资源与参考仅保留本机，单词对照不代表完整合成。

同次受限请求到后端音素可用 `npm run capture:kind-quote-pipeline` 采集，再用 `npm run compare:kind-raw-pipeline -- <参考目录> --independent --pronunciations` 对照；该路径要求词典候选存在，且尚未完成声调、完整韵律及声学输入。

受限单汉字编码器实验用 `npm run compare:single-han-encoder -- <同次参考目录>` 对照；入口只接受默认语速、单候选且无实体属性的普通单字，排除数字和“一、不”，仍不构成完整文本或生产接口。

受限多字单词编码器实验用 `npm run compare:han-word-encoder -- <同次参考目录>`；仅默认语速、2–8 字单候选普通词，排除数字、一/不、重复字与轻声。编码器张量一致不代表 CPU 与 Wine 波形数值完全一致。

英文跨语言映射隔离对照可用 `AASC_TTS_TEXT=hello npm run capture:cross-pron-map-probe` 采集，再执行 `npm run compare:cross-pron-map -- <参考目录>`；仅接受小写单英文词，资源、授权及参考数据留在本机。该探针不代表完整英文前处理或生产合成。

受限已分词英文研究对照可用 `npm run compare:english-word-encoder -- <跨语言探针参考目录>`；仅覆盖默认语速、唯一词典候选或受限未登录大小写词。它不验证全文分词或音频等价，实际 CPU 合成已出现长度差异。

跨语言词性单编号隔离对照使用 `npm run probe:dll-cross-pos`；只在参考进程执行原 DLL，独立映射模块不依赖 Wine，词性候选组与整句尚未覆盖。

英文词典到中文词性候选的隔离对照使用 `npm run probe:dll-cross-candidates`；输出对照数、词典命中与未覆盖数，仅验证原候选准备，未覆盖完整句子或生产服务。

受限单小写英文请求可用 `npm run capture:kind-quote-pipeline` 采集后执行 `npm run compare:kind-raw-pipeline -- <参考目录> --independent --pronunciations --english`，仅研究默认语速下文本不变、无属性的单词；结果不证明 CPU 音频等价。

当前研究单词入口受限于单个1–127字符ASCII字母词和默认语速；包含原混语、短拼读、有界复合词、大小写网络、词典单候选及无候选LTS后备。整词多候选按独立中文上下文选择；大小写普通片段按原模式7执行词典/词形模式1及空输出后备，复合词片段按原固定模式1选择候选0并支持已恢复的词形提供器。它仍不是通用生产前处理入口。

大小写原发音路径可用 `AASC_TTS_TEXT=OpenAI npm run capture:case-pronunciation-trace` 隔离采集，清单校验调用数和落盘完整性；零调用仅表示指定两个原函数未执行。捕获数据不进入 Git。

原大小写网络可用 `npm run probe:dll-case-network` 与隔离原函数比较；`npm run compare:case-pronouncer -- <case-pronunciation 参考目录>` 验证受限片段及拼读。网络完整匹配时支持独立显式发音注解、单字母拼读、普通片段唯一词典发音或无候选原始LTS；部分匹配与多候选拒绝，不代表任意英文或音频等价。

原拼读器可用 `AASC_TTS_TEXT=OpenAI npm run capture:spellout-probe` 隔离采集，再执行 `npm run compare:spellout-probe -- <参考目录>` 核验 UTF16、空项、多字符及容量边界；该参考运行 Wine，独立拼读实现不依赖 Wine。

长缩写的同次比较使用 `npm run compare:english-word-encoder -- <参考目录> --source-trace`；大小写注解片段使用 `npm run compare:case-pronouncer -- <参考目录>`。`npm run probe:dll-syllables` 同时核验原音节串验证器和低层重切；独立运行时不加载DLL。新增字母表实际CPU合成仍有300采样时长差异，不能据张量一致替换Wine。

`npm run probe:dll-compound-fragment` 隔离核验原模式1首候选选择、错误和容量复制；`compare:compound-pronouncer` 比较原始片段/组合，`compare:english-word-encoder -- <参考目录> --compound` 同时核验独立原始组合和最终声学输入，组合后可能因原有效性检查而重切音节。

研究单词入口的混语委托已扩大至原127字符上限，仍要求属性80精确词典命中及唯一名称映射。`compare:english-word-encoder -- <参考目录> --source-trace` 对普通英语用事件8，对混语委托用事件11验证原来源，最终都核验同次词对象与模型输入；来源缺失或无调用仍失败。裸单字母大小写片段优先原拼读表，不作普通词典选音。

## 2026-12-06 当前句内中文路径

CPU实验服务使用正式本地资源时，`textToPhonemeChunksAsync` 对1–127字纯汉字请求使用独立原词典/POS/FCS/RNN/CRF和词内声调，不再使用这类输入的通用拼音。前处理在工作线程中惰性复用，支持取消、超时和异常重建；服务停止会回收其拥有的线程。未覆盖词状态返回422，不静默换读法；同步辅助接口及其他混语/数字/标点仍属于既有实验路径。Wine仍默认，尚未完整复刻。

隔离对照（只有参考采集/探针运行Wine）：

```sh
npm run probe:dll-phone-compare
npm run probe:dll-rnn-writeback
npm run probe:dll-han-fallback
AASC_TTS_TEXT=今天下雨明天天晴 npm run capture:case-kind-quote-pipeline
npm run compare:pronunciation-rules -- <参考目录> --rnn-trace --fallback-trace
AASC_TTS_TEXT=今天天气很好欢迎来到这里 npm run capture:tone-kind-quote-pipeline
npm run compare:han-context-encoder -- <参考目录>
```

RNN普通有效候选已恢复原首匹配/词典MISS/命中无匹配语义；“难、乐、很难、难啊、行不行”等不再因有效候选一律拒绝。source16词典回退保留原POS空值；“明天天”由“明天＋天”获得原首候选发音，缺字和容量截断明确拒绝。29条中文请求的整句模型输入一致，59次真实服务合成机制通过，均不等于任意文本或波形等价；两条新音频仍有±300采样差，完整规范化、韵律、原Sonic语速和数值差异继续待处理。

边界补测：99字/99词请求与Wine的后端、第三声组和模型输入一致；127字/127词请求通过实际HTTP合成，未沿用旧64词保护。旧69项中英文/FCS回归通过。边界长句音频仍少300采样，不能把输入对齐记为音频等价。

追加日期、序数、叠词及专名对照后，累计42条中文输入通过同次原张量核验，包括99字长句；正式模型专项含99/127字两条常驻回归，共59次合成通过。支持范围仍由实际词状态校验约束，不据样本通过声明任意文本完成。
