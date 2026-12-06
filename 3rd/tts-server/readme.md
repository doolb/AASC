# Balabolka TTS Web Server

基于 Node.js 和 Balabolka 命令行工具 本地文字转语音服务。

该项目提供了一个 Web 界面和 HTTP API，允许用户通过浏览器或程序调用本地 TTS 引擎生成语音。支持语音选择、语速调节，默认使用 Microsoft Xiaoxiao 语音。

## 功能特性

- **Web 界面**：简洁直观的操作界面，支持实时预览。
- **语音列表**：自动获取系统已安装的 SAPI 5 语音。
- **语速控制**：支持 -10 到 10 的语速调节滑块。
- **默认语音**：自动选中并默认使用 "Microsoft Xiaoxiao" (如已安装)。
- **API 接口**：提供标准的 RESTful API，方便其他程序调用。
- **低依赖**：仅需 Node.js 和 Balabolka Console，无需复杂的运行环境。

## Wine 内存模型诊断

从项目根目录运行 `npm --prefix 3rd/tts-server run probe:wine:onnx`。工具需要 Wine、MinGW 编译器、已准备的 Wine 运行时及模型，会在系统临时目录建立隔离环境并尝试一次中文合成，输出捕获模型的路径和数量。可通过 `AASC_ONNX_TIMEOUT_MS` 设置超时毫秒数（默认 90000）。捕获文件仅供本地诊断，不提交到 Git。该工具不提供 Vulkan 推理；模型中含有需要额外支持的自定义算子。

## Android 离线 TTS APK

`android-tts/` 是独立的 Android TTS 应用，内置 Xiaoxiao 模型，不依赖本服务和网络。构建 debug APK：

```bash
npm run build:android-tts
```

产物位于 `android-tts/app/build/outputs/apk/debug/app-debug.apk`，仅支持 arm64-v8a、Android 8.0+。

## Android 离线语音识别 APK

`android-asr/` 是独立的 SenseVoice 离线语音识别应用，内置模型，支持录音、选择音频、识别耗时和自动/大核/小核 CPU 模式：

```bash
npm run build:android-asr
```

产物位于 `android-asr/app/build/outputs/apk/debug/app-debug.apk`。启动应用后可显式开启 HTTP 服务，默认监听 `0.0.0.0:18080`，浏览器访问根路径即可使用普通网页：

```bash
浏览器打开 http://设备IP:18080/
curl -X POST -H 'Content-Type: audio/wav' --data-binary @sample.wav http://设备IP:18080/api/asr
curl http://设备IP:18080/health
```

网页支持选择 WAV、浏览器录音和显示识别耗时；浏览器录音需要 HTTPS 或 localhost 安全上下文。HTTP 服务仅用于受信任局域网测试，APK 仅支持 arm64-v8a、Android 8.0+。

## Android RapidOCR 图片测试 APK

`android-rapidocr/` 是独立的 RapidOCR 图片测试应用，内置 PP-OCRv6 中文 ONNX 模型。APK 页面加载模型后可选择“自动 / 大核 / 小核 / 单大核 / 单小核”推理线程模式；单核模式将 ORT intra-op 线程和 affinity 都限制为一个核心。应用启动默认 `0.0.0.0:18080` HTTP 服务，浏览器访问根路径可以手动上传 JPG、PNG 或 WebP 图片，显示识别文本、耗时、CPU affinity 状态、置信度和文字框。

构建 debug APK：

```bash
npm --prefix 3rd/tts-server run build:android-rapidocr
```

产物位于 `android-rapidocr/app/build/outputs/apk/debug/app-debug.apk`。HTTP 服务启动后：

```bash
浏览器打开 http://设备IP:18080/
curl http://设备IP:18080/health
curl -X POST -H 'Content-Type: image/png' --data-binary @sample.png http://设备IP:18080/api/ocr
```

服务仅用于受信任局域网测试，不提供鉴权；CPU affinity 失败时自动回退系统调度；APK 仅支持 arm64-v8a、Android 8.0+。模型唯一源文件位于 `res/models/rapidocr/`，构建时复制进 APK，不需要联网下载。

## 环境要求

- **操作系统**: Microsoft Windows 7/8/10/11
- **运行时**: Node.js (建议 v12.0.0 及以上)
- **TTS 引擎**: [Balabolka Command Line Utility (balcon.exe)](https://www.cross-plus-a.com/bconsole.htm)

## 安装步骤

### 1. 准备 Balabolka

1. 访问 [Balabolka 官网](https://www.cross-plus-a.com/bconsole.htm) 下载 `balcon.zip`。
2. 解压文件，并记住 `balcon.exe` 所在的完整路径（例如：`.\balcon\balcon.exe`）。

### 2. 准备项目

1. 将项目代码下载到本地。
2. 在项目根目录下打开命令行，安装依赖：

## 独立CPU晓晓实验服务

`npm run start:cpu`使用已有HTTP契约，需部署Python CPU依赖、系统Sonic、正式授权模型和`AASC_TTS_MODEL_LICENSE`。启动会检查Sonic，授权不写入命令或日志。AASC `tts.server`显式选`cpu`才启动，Wine仍默认。127码元内的普通汉字/标点、汉字/数字普通单句、ASCII英文单句及普通混语/缩合词已使用独立原上下文、原文/规范化组POS、TN来源和默认韵律，在同一个可取消线程中复用。各文本段用原21档float32 Sonic/quality1独立变速后拼接WAV。未知状态明确422；完整混语、结构化输入、原拆段、声音数值和长期质量仍未全部验收。

`npm run test:cpu` 校验HTTP机制；`npm run test:cpu:real` 使用环境授权做正式模型回归，报告和音频仅保留本机缓存。完整复刻进度与隔离对照说明见[独立项目使用文档](../microsoft-tts-vulkan-test/docs/usage.md)。
