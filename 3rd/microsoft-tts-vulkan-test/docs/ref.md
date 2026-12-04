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
