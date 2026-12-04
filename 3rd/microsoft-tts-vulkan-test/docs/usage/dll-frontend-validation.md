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

模型语言资源仍留在授权模型目录，CPU 服务自动只读加载 ChineseToneData、EnUS 属性词典、LTS 及原音节化。缺少原资源时保留有限兼容路径，损坏则报错。运行时不执行 DLL，不需要 Wine；FFmpeg 用于非零语速，eSpeak NG 只用于缺资源或未支持拉丁字符的 IPA 兼容。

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
