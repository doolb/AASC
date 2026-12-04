# DLL 文本前端复刻伪代码

## 已有声明与新增定义

```text
已有 = loadPhoneTable / contextualReadings / wordTones / textToPhonemeChunksAsync
新增 = thirdToneSandhi / loadChineseToneData / parseChineseToneData / resourceNeutralPositions
加载音素表时顺序读取模型语言文件的 GUID 资源节点
检查文件类型、128MiB 上限、根 GUID、节点边界和八字节对齐，最多 1024 个节点
定位 ChineseToneData(type GUID + instance GUID)，只读取至多 1MiB 的目标区段
解析两个相对字符串偏移表；验证偏移、UTF16 边界、终止符和成对结构
资源不存在 -> 明确保留原有限规则；资源存在但无效 -> 初始化失败
把小型词对绑定到当前音素表的弱引用，不缓存完整文件

按完整中文语境取得基础拼音 -> 明确数词及经过验证的分词修正
用最终单组长度从右向左处理第三声
连续第三声从末尾交替 3/2；长度恰为三时第一个另改为 2
标出原资源词对中的轻声位置，排除已验证不触发的三组动宾词对
第三声处理后再应用轻声标记 -> 音素表编号 -> 原 CPU 推理链
```

## 隔离验证

```text
probe:dll-tones:
    检查原 DLL SHA-256 与已分析版本一致
    将探针编译到独立忽略缓存，在隔离 Wine 进程加载原 DLL
    对 10354 组构造输入执行 RVA 0x2256a0
    对照独立 thirdToneSandhi，报告差异数；任何差异退出失败
compare:reference:
    读取参考目录全部编码器分句，检查元数据、字节数和编号边界
    独立前端生成输入，编辑距离对齐并分类词界/声调/音素差异
    仍有差异或不支持输入 -> 退出失败，不能将部分匹配记为整体通过
普通 npm test:
    不运行 Wine，不依赖正式资源；用人工构造容器测试边界/截断/偏移与轻声顺序
```
