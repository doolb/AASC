# 独立 CPU 微软 TTS（实验）

`tts.server` 的引擎选项增加 `cpu`。它使用独立 Python ONNX Runtime CPU 推理和 Node 文本前处理，运行时不调用 Wine 或微软 Linux TTS SDK。默认仍为 `wine`；当前不能替代全部 Wine 输入和音色。

## 桌面服务器准备

- 保留授权模型于 `3rd/tts-server/models/extracted`，需包含三个封装模型和 `phones.txt`。
- 在 `3rd/microsoft-tts-vulkan-test/.venv` 安装 `requirements-cpu.txt` 的依赖；自定义解释器用 `TTS_CPU_PYTHON`。
- 安装 FFmpeg，或以 `TTS_CPU_FFMPEG` 指定可执行文件；非零语速需要它。
- 在启动 AASC 的进程环境中提供 `AASC_TTS_MODEL_LICENSE`，格式为现有授权要求的 `Key:` 字符串。不要写入任务参数、源码、日志或提交记录。
- 在任务页面为 `tts.server` 显式选择 `cpu`，服务就绪后沿用原 HTTP 调用及内存音频缓存。失败会保持原 URL；停止后恢复启动前的 URL。

也可用 `npm --prefix 3rd/tts-server run start:cpu` 独立启动，仅监听 `127.0.0.1`。独立启动支持 `PORT`、`TTS_CPU_MODEL_DIR`；队列选项为 `TTS_CPU_WORKERS`（默认 1，最大 4）、`TTS_CPU_MAX_QUEUE`（32）、`TTS_CPU_QUEUE_TIMEOUT_MS`（20000）、`TTS_CPU_TIMEOUT_MS`（60000）。没有新增 HTTP 配置接口。

## 范围和限制

- 保持 `/api/tts`、`/api/voices`、`/api/tts/status`；健康状态注明 `engine=cpu` 和 `experimental=true`。只报告 `Microsoft Xiaoxiao`，其他音色返回 422。
- 支持中文、常用标点、一般整数/小数/百分数、ISO 日期、年份和时间规范化。原文最多 512 字符，规范化最多 1024 字符，音素总数最多 4096；每句最多 80 字后分块。
- 英文仅限已对照的 `AASC/hello/world/test/server/Microsoft/Windows/Linux/Android/CPU/GPU`，不支持任意英文、任意缩写、其他语言、表情或 SSML。未知输入返回 422，不静默替换。
- `speed` 为 -10 到 10 整数，按参考推导在波形后处理；极限语速听感尚未人工验收。多音字、长数词的变调、韵律和强制分块边界仍有差异。Windows 16 位饱和乘加兼容暂不实现。
- 仅在本机 Linux 桌面实测。现有 Offline 服务包只打包主服务源码，CPU 第三方目录、Python 环境、模型和授权须独立部署；本轮未构建 APK 或发布模型。

## 自测

```bash
npm run test:tts-cpu
npm run test:tts-cpu:real
npm run benchmark:tts-cpu
```

后两项需要本机正式模型和环境授权；测速会在隔离端口启动 Wine 参考服务，完成后关闭，不修改生产服务。音频、参考张量和报告只保存在独立项目忽略的 `.cache/`，不能提交。独立模型和前处理自测使用 `npm --prefix 3rd/microsoft-tts-vulkan-test test`，先把虚拟环境的 `bin` 加入 `PATH`。
