# 服务端晓晓 CPU 语音生成

## Windows x64 Node min

在控制端“声纹 → 服务器语音功能”打开“启用服务器语音生成”。此前已开启的，更新重启后自动准备。首次约下载 80 MB，进度和重试信息显示在开关下方。“本机语音已就绪”表示可使用。要让聊天在服务器合成，请把对应语音服务选为“系统原生”，将 TTS 生成设备选为“服务器”。显示端优先和云端服务仍遵循原选择。

Windows x64 使用原生 C++ CPU 程序，仅支持晓晓，无需安装 Python、Wine 或单独运行任务。关闭开关会中止下载、释放本机服务并沿用原有设备切换规则。每个文件最多尝试三次，失败后关闭再开启可重试；完整缓存下次校验后直接复用。数据位于 Node min 数据根的 `windows-tts/20270102-1/`。

自动模式只接管项目默认地址 `http://127.0.0.1:3001/api/tts`、其 localhost 写法及旧默认 `http://192.168.1.16:3000/api/tts`，使用动态回环端口。显式配置的其他地址仍按原设置访问。若需要固定端口，开关启用后可手工启动 `tts.server`，旧 Wine 参数在 Windows 上也使用原生 CPU。任务结束恢复自动模式或原地址。

出包机使用 `node scripts/ops/prepare-windows-tts.js YYYYMMDD-N` 生成版本目录和代码内校验清单。程序及权重按版本发布到 `aimodel/windows-tts/`，现有词典位于 `aimodel/tts/`。先核验所有 HTTPS 文件，再发布签名代码更新。不要将运行文件或授权写入 Git。

## Linux 独立服务与实验环境


- 保留授权模型于 `3rd/tts-server/models/extracted`，需包含三个封装模型和 `phones.txt`；保留 `MSTTSLocZhCN.dat` 可复用原模型的重复词轻声词对；保留 `MSTTSLocEnUS.dat` 自动启用独立原词典、LTS 和原音节化。缺少该资源时只使用有限规则，资源存在但损坏会明确报错。
- 在 `3rd/microsoft-tts-vulkan-test/.venv` 安装 `requirements-cpu.txt` 的依赖；自定义解释器用 `TTS_CPU_PYTHON`。
- 安装 FFmpeg，或以 `TTS_CPU_FFMPEG` 指定可执行文件；非零语速需要它。
- 有 EnUS 资源时，英语优先原词典/LTS。eSpeak NG（可用 `TTS_CPU_ESPEAK` 指定）用于缺少原资源或原 LTS 不支持的拉丁字符兼容，只输出音素；覆盖文本已在其不可执行时通过实际合成。实际音频始终由晓晓 CPU 模型生成。
- 在启动 AASC 的进程环境中提供 `AASC_TTS_MODEL_LICENSE`，格式为现有授权要求的 `Key:` 字符串。不要写入任务参数、源码、日志或提交记录。
- 在任务页面为 `tts.server` 显式选择 `cpu`，服务就绪后沿用原 HTTP 调用及内存音频缓存。失败会保持原 URL；停止后恢复启动前的 URL。

也可用 `npm --prefix 3rd/tts-server run start:cpu` 独立启动，仅监听 `127.0.0.1`。独立启动支持 `PORT`、`TTS_CPU_MODEL_DIR`；队列选项为 `TTS_CPU_WORKERS`（默认 1，最大 4）、`TTS_CPU_MAX_QUEUE`（32）、`TTS_CPU_QUEUE_TIMEOUT_MS`（20000）、`TTS_CPU_TIMEOUT_MS`（60000）、`TTS_CPU_START_TIMEOUT_MS`（初始化 30000）。没有新增 HTTP 配置接口。

## 范围和限制

- 保持 `/api/tts`、`/api/voices`、`/api/tts/status`；健康状态注明 `engine=cpu` 和 `experimental=true`。只报告 `Microsoft Xiaoxiao`，其他音色返回 422。
- 支持中文、常用标点、一般整数/小数/百分数、分数、横杠编号、温度、货币及常见单位、ISO 日期、年份和时间规范化。原文最多 512 字符，规范化最多 1024 字符，音素总数最多 4096；优先约 80 字处按弱标点和完整词组分块，单个长词不拆。
- 通用英文不再受 11 词限制，支持中英混合、缩合词、英文数字和常用带重音字母词；保留已有词的兼容读法。按 Wine 晓晓的数值语义，英文片段中的 `version 3.5` 也读“三点五”；拉丁单词仍由英语前端读取。
- 用户确认仅需晓晓，不扩展其他音色。原词典保留候选，但当前使用首发音；专名、同形异音、大小写拆分及部分韵律仍可能与微软不同；其他语言、表情和 SSML 不在范围，不能把通用 G2P 视为所有发音正确率保证。
- `speed` 为 -10 到 10 整数，按参考推导在波形后处理；极限语速及完整韵律听感尚待人工验收。已从原 DLL 移植组内第三声状态机，并独立读取原轻声词对；已补按位数字读法、连续标点/省略号和部分词边界切分；Windows 16 位饱和乘加兼容暂不实现。
- Linux 独立服务沿用原有部署方式，Python 回退路径需要独立环境和授权。

## 自测

```bash
npm run test:tts-cpu
npm run test:tts-cpu:real
npm run benchmark:tts-cpu
```

后两项需要本机正式模型和环境授权；测速会在隔离端口启动 Wine 参考服务，完成后关闭，不修改生产服务。音频、参考张量和报告只保存在独立项目忽略的 `.cache/`，不能提交。独立模型和前处理自测使用 `npm --prefix 3rd/microsoft-tts-vulkan-test test`，先把虚拟环境的 `bin` 加入 `PATH`。

原 DLL 的隔离探针与参考差分命令见 [组件验证说明](../../3rd/microsoft-tts-vulkan-test/docs/usage/dll-frontend-validation.md)。这些命令才使用 Wine，CPU 服务启动和合成不执行探针。

原 LSTM 分词已有独立验证模块，但尚未进入服务；仍需原韵律组词及上下文发音选择。完整规范化/停顿/语速行为没有全部复刻，CPU 不能视为 Wine 的等价替代。
