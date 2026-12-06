# 外部参考

- [eSpeak NG 命令行说明](https://github.com/espeak-ng/espeak-ng/blob/master/src/speak-ng.1.ronn)：`-q` 禁止语音输出，`--ipa` / `--sep` 输出音素，`--stdin` 读取文本。本机验证版本 1.52.0，输入补行结束符；只作前处理，不用于生成最终 WAV。
- [eSpeak NG 美国英语音素定义](https://github.com/espeak-ng/espeak-ng/blob/master/phsource/ph_english_us)：英语音素输出的来源。项目映射和音节代码独立实现，不包含微软私有前端或运行库。

- 原 DLL：本机 tts-server/wine/bin/embedded.tts 扩展，版本 SHA-256 与函数定位见 [DLL 复刻设计](design/dll-frontend-replica.md)。仅研究与隔离参考，不进入 CPU 运行时。
- [Ghidra 官方项目](https://github.com/NationalSecurityAgency/ghidra)：本机静态分析使用 11.4.2；生成工程和反编译输出不入 Git。

- 本机原资源 `MSTTSLocEnUS.dat` / `MSTTSLocZhCN.dat`：CCompAttribLex、Huffman/位哈希及 LTS 决策树的只读来源；不提交资源或导出词条。原装载/查询/预测 RVA 与验证数据范围见 DLL 设计和 spec。
- 本机 Wine `ucrtbase.dll`：LTS 候选排序的实际导入实现。已分析 SHA-256 `fbde963fccc2ed54e63c40cab315ca0dc82d406ee0ae69d412b473f790eab24a`，只复刻排序行为；不进入独立运行时。

- 原 DLL `CBlstmWordBreaker` / `CSyllableSeg` / `CTransducer`：函数、资源 GUID、实际验收范围及待移植调用链见组件设计/spec。只保存算法与人工夹具，不分发原向量、权重、词表、采集音素或音频。

## TN 网络反汇编定位（2026-12-04）

沿用固定 embedded.tts.dll SHA-256。factory 0x150230 调用虚表第0项0x14fde0（内存装载），不是0x150020（文件装载）。网络构造0x1c0a54、魔数/版本读取0x1c0fb4、主体0x1c1058、表读取0x1c2810/298c/2ad8/2c18/2d4c/2eac/2ffc；UTF16查找0x1c06d0，首字符预筛0x1c18c0。

后续匹配主链0x14a260 -> 0x14e318 -> 0x14c66c；脚本0x1c554c及输出树0x14f884/14f97c仍需移植。隔离原函数已能创建输入带和输出树，但未形成独立规范化结果验收。反编译和临时探针仅在本机忽略缓存。


本轮指令及隔离原函数确认：0x1c0b40为子规则转移（容量不足122），0x1c0670为顶层域过滤，0x1c0c3c/0x1bfc7c为普通字面消费（容量不足0x80004005）。默认C locale的 `_wcsnicmp` 只观察到ASCII折叠，不能用JS Unicode大小写替代。

递归匹配0x14c66c调用0x14bea0有序队列和0x14bf40状态合并；后者保留同代价候选森林。当前独立识别器只合并最低代价状态并核对前缀长度，未复刻该森林。输出树0x14f97c、叶节点0x1c0000/0x1bf9bc、脚本生成0x1c4134及执行0x1c554c已静态定位但未实现；不可直接用局部数字输出替代完整CTextNormalizer链。新增隔离输入/匹配/释放探针 `dll-tn-prefix-reference.c`，调用前沿用固定DLL指纹检查。反汇编输出仅留本机忽略缓存。

## 输出及候选继续核对（2026-12-04）

- 0x1c0000：非禁用输出候选数量决定空序列、单叶或choice，不能仅选最低代价叶。0x1bf9bc：输出文本、跨度、代价及停顿标志，调用0x1bf5dc复制表7属性；属性上层含义尚未恢复。
- 原`ucrtbase!iswspace`对全部65536 UTF16值枚举；空白包含NEL/NBSP/全角空格，不含BOM，不能以ASCII或JS trim替代。大小写折叠与空白分类是不同函数行为。
- 0x14e318在构建最终OutNetwork前会经过0x1519b4、0x1520a0及条件脚本执行0x1c4134/0x1c554c/0x1c4bac；不能把该入口结果一概称作脚本前树。开启原文回退参数时追加cost=ffff候选，对照非禁用候选时必须排除。
- 原输出可共享节点；`dll-tn-prefix-reference.c`按指针去重为有界节点图，避免重复展开。独立来源图是语义研究结构，不声称复刻原内存布局或候选顺序。

进一步静态核对0x14ef8c（空来源）、0x14f064/0x14f3b4（共享森林构造）、0x1515cc（后序节点列表）、0x151734（展开规模）、0x1518f0（代价窗口）、0x151990（代价比较）及0x1519b4（总剪枝）。x64指令确认目标规模1500..2000、最多10轮；常量0x4ae0d8为float32 2，0x4adf3c为0.5。原先仅保留同分来源的理解已修正：0x14bf40/0x14baac保留不同前驱的高代价替代路径。静态定位不等于剪枝已通过独立动态验收。

- [Unicode3.0 UnicodeData](https://www.unicode.org/Public/3.0-Update/UnicodeData-3.0.0.txt) 与 [PropList](https://www.unicode.org/Public/3.0-Update/PropList-3.0.0.txt)：独立句子字符属性的公开来源，SHA-256固定在生成器及生成数据中；仅取旧版公开属性范围，附带data/UNICODE-LICENSE.txt。分类差异以本机原DLL全65536码元对照为准，不保存其私有原表或捕获输出。
