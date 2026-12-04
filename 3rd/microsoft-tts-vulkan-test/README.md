# 微软 TTS Vulkan 独立测试

## 独立 CPU 文本服务（实验）

`model_loader.py` 在内存加载正式封装模型，`text_normalizer.mjs` / `text_frontend.mjs` 提供有限文本前处理，`cpu_worker.py` 常驻复用独立 CPU 引擎。CPU 依赖单独列在 `requirements-cpu.txt`，不需要 Vulkan、Wine 或微软 Linux SDK；Wine 只用于参考采集。

兼容 HTTP 服务和 AASC `tts.server` 的显式 `engine=cpu` 已接入，默认仍为 Wine。环境授权、启动和自测见 [主工程 CPU TTS 使用说明](../../docs/usage/tts-cpu.md)。支持晓晓、中文数值规则、通用英文及主要韵律；通用英文需要系统 eSpeak NG，旧 11 词仅作兼容覆盖。用户只需要晓晓，不扩展其他音色。专名、同形异音、完整韵律及人工质量仍待验收，不能把合成或 ASR 成功视为全面替代 Wine。

此项目独立测试已捕获的微软 TTS 模型：编码器、流式解码器和声码器可使用 ONNX Runtime WebGPU 的 Vulkan 后端执行部分节点，其余操作使用 CPU。独立推理不连接 Wine 服务；任意文本前处理和与 Wine 完整链路的数值一致性尚未完成。

准备 Python 环境及依赖：

```bash
cd 3rd/microsoft-tts-vulkan-test
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -r requirements.txt
```

输入目录需要包含本机捕获的 `model-001.bin`、`inputs.json`、`input-0.raw`、`input-1.raw`。当前工作区的一份实测样本在本项目 `.cache/sample/`，样本和 profiling 文件不提交 Git。运行：

```bash
npm run benchmark -- --input-dir .cache/sample --repeats 3
npm test
```

测试先预热再分别统计 CPU 和 GPU 耗时中位数，核对各输出形状与数值，并从 ONNX Runtime profiling 汇总每个执行提供程序的节点事件；事件数包含预热和每次重复，不能直接作为唯一节点数。没有 GPU 节点或输出不一致会报错。模型和样本由本机另行准备，重新检出仓库后不会自动出现。

## Wine 版模型的 CPU 重放

先执行参考采集（需要已准备的 `../tts-server` Wine 版运行时、模型、Wine 和 MinGW 编译器）：

```bash
npm run capture:reference
```

将命令输出的参考目录传给独立 CPU 重放；CPU 推理本身不使用 Wine 或微软 Linux TTS SDK：

```bash
npm run cpu:replay -- --reference-dir .cache/reference-实际目录名
```

重放以捕获的文本对应模型输入为起点，尝试将流式自定义算子转换为普通 ONNX 算子，保存 `.cache/cpu-experimental.wav` 并逐级报告与 Wine 参考的误差。若误差超过容差，命令返回退出码 2。参考目录和音频保留在本地缓存，不提交 Git。

## 自定义算子和流式解码器研究

`probe:operators` 构造单算子模型，使用隔离的 Wine 进程调用微软 DLL，并与独立 CPU 研究代码比较。需要 ONNX Runtime C 头文件（默认优先使用 `.cache/ort115/`，其次 `/usr/include/onnxruntime/`；也可用 `--include-dir` 指定）以及上节的 Wine、MinGW 和运行时。

```bash
npm run probe:operators
npm run decoder:compare -- --reference-dir .cache/reference-实际目录名
npm run cpu:stream -- --reference-dir .cache/reference-实际目录名 --encoder-mode cpu
```

`decoder:compare` 用参考分段验证独立解码器；`cpu:stream` 在独立 CPU 上运行编码器、流式解码器和声码器，输出 `.cache/cpu-stream-cpu.wav`。可以指定 `--encoder-mode reference` 单独验证编码器之后的链路。两种模式均使用捕获的数据和分段，尚不支持任意文本；不一致时返回退出码 2。可用 `AASC_TTS_TEXT` 环境变量为参考采集指定不超过 100 字符的文本，超过采集分段上限的样本会被拒绝用于对照。

当前两个样例的参考编码器后半链路通过数值容差；独立 CPU 编码器仍有偏差。算子规则及验证范围见 [算子分析](docs/design/custom-operator-analysis.md)。

也可以从现有封装模型在内存中加载三个 ONNX 模型：将模型授权放入环境变量 `AASC_TTS_MODEL_LICENSE`，然后运行 `npm run cpu:stream -- --reference-dir .cache/reference-实际目录名 --model-dir ../tts-server/models/extracted`。授权不会作为命令行参数传递，模型不落明文文件；该模式仍需要捕获的文本输入和分段。

## Vulkan/CPU 混合合成

在已激活上述 `.venv`、准备好 Wine 捕获数据并安装 Vulkan 驱动后运行：

```bash
npm run vulkan:stream -- --reference-dir .cache/reference-实际目录名 --repeats 3 --wav .cache/vulkan-stream.wav
```

每条路径先预热一次，再记录启用 profiling 的初始化与分阶段耗时中位数；同时输出 Vulkan 和 CPU WAV、逐阶段数值误差以及执行事件统计。事件包含预热与所有重复，并非唯一节点数。模型中不受 WebGPU 支持的节点、Python 流式状态及预后处理使用 CPU；未发现实际 GPU 执行会报错，与 CPU 差异超过 1e-4 返回退出码 2。样本基于捕获输入与分段，不能输入任意文本。

本机 Celeron 3865U / Intel HD Graphics 610 的两个样本中，GPU 混合路径中位数约 624 / 530 毫秒，CPU 对照约 257 / 247 毫秒；各阶段 GPU 与 CPU 事件、具体误差和测试口径见 [设计文档](docs/design/vulkan-tts-test.md)。
