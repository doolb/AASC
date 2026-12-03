# Android ASR 核组与模型权重共享

> 2026-12-03：正式ASR已迁移GPU，本文保留历史CPU配置说明。当前设置见[GPU推理](gpu-inference.md)，旧ASR核数仅作协议兼容，不再启动CPU识别。

2026-12-03：ASR优先派单修复已实现，普通withserver APK已覆盖安装到原设备并验证1大1小/优先大核；Offline/min APK仍需对应签名出包。原生行为以安装包含本次修复的APK为准。

在控制端现有 ASR CPU 设置中配置大核数和小核数。新版ASR的“优先大核”只决定派任务顺序，保留配置核数：有空闲大核先用大核，大核忙时立即使用空闲小核组，都忙时排队。关闭后按空闲槽FIFO领取。只切换偏好不重载ASR模型。旧APK仍可能把请求总核数优先分配给大核，需安装修复版。

| 配置 | 音频工作组 | 推理线程 |
|---|---:|---|
| 1 大核、1 小核 | 2 组 | 大核、小核各 1 线程；开启优先大核仍保留两类核心 |
| 2 大核、4 小核 | 3 组 | 两个大核各 1 线程，小核组 4 线程 |
| 1 大核、4 小核 | 2 组 | 大核 1 线程，小核组 4 线程 |
| 0 大核、4 小核 | 1 组 | 小核组 4 线程协作一条音频 |

每个大核可独立识别一条音频，全部选中的小核协作识别另一条；额外音频等待空闲工作组。小核线程数包含调用线程，实际并行程度取决于算子与设备状态。大小核共享只读模型权重，各条音频的输入、输出和中间计算内存仍独立。

长语音服务端并发默认 1，继续单独生效。小核组协作同一条音频不需要提高长语音并发；增加并发会让更多音频同时占用工作内存。

内存准入按一份基础 400 MiB、每额外工作组 192 MiB、每组内额外推理线程 16 MiB 保守估算。2 大核+4 小核的预算为 832 MiB；这些预算不是实测占用或硬内存限制。无法承载全部工作组时回退一个槽；仅有小核组时仍保留全部小核线程，预算不足会报告内存不足。设备回报的实际槽位、线程数和共享状态与配置核心数分开记录。

开发/出包机先运行 `npm run prepare:android-asr-shared`。普通/Offline 的已有 APK 构建入口也会自动执行该步骤；需要 Linux Android SDK/NDK 28.2.13676358、CMake/Ninja 及归档工具。生成 AAR 位于 `build/android-asr-shared/`，原始 Sherpa AAR 保留为校验输入。Gradle 会拒绝输入指纹过期或摘要不匹配的产物。Offline APK 构建仍须在持有对应签名密钥的出包机执行，待出包状态见 `release/offline-release-status.json`。

验证入口：

```sh
npm run test:android-asr-shared
npm run test:android-asr-shared:native -- --model
npm run test:android-asr-shared:jvm
npm run test:android-asr-shared:device -- 设备ADB序列号
```

设备专项使用独立 `app_process`，不安装 APK 或修改控制端配置。默认掩码针对 SM-N9500：大核 CPU4、小核 CPU0–3；其他设备通过 `AASC_ASR_PROOF_BIG_MASK`、`AASC_ASR_PROOF_LITTLE_MASK`、`AASC_ASR_PROOF_LITTLE_THREADS` 指定合法掩码和线程数。`AASC_ASR_PROOF_GROUPS=big/little/both` 可单独比较核组；`--independent` 选择原始 AAR 对照。运行库、测试 WAV 与模型按 SHA-256 复用，Android 9 旧内核使用 `/proc/self/smaps` 累加 PSS。

桌面内存基准使用 `npm run test:android-asr-shared:native -- --memory independent` 与 `--memory shared` 分别启动独立进程。测量只包含 ASR 测试进程，不包含显示 WebView、内置 Node、声纹/TTS/MNN 等其他模块；具体结果及限制见[自测记录](../spec/self-test.md)与[任务记录](../task/2026-12-02_ASR小核合并与模型共享方案.md)。

只读CPU运行状态的 `asr.runtime.preferBigCores` 表示当前实际应用的ASR派单偏好，工作组/线程数与共享权重状态仍分别上报；旧APK未提供该字段时不推断其状态。本次语义修复只作用于ASR，TTS/LLM仍沿用现有各自策略。

本次已验证的[普通withserver APK](http://120.79.245.103/mnt/node-min/aasc-display-withserver.apk?sha=141b14afddfd)：285,855,760字节，SHA-256 `141b14afddfd784238eba3c45ef686101c2821ea6ea826c567929fdfc3d53c3f`。
