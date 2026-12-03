# Web MediaCenter

基于 WebSocket 的实时媒体展示控制系统，支持多显示端连接和统一控制。

## 功能特性

- 多显示端支持：支持多个显示设备同时连接
- 实时控制：通过 WebSocket 实现低延迟的实时控制
- 媒体管理：支持图片、GIF、视频的上传和播放
- 画面适配：支持多种画面填充模式（适应、高度铺满、宽度铺满、裁剪）
- 旋转裁剪：支持 0°、90°、180°、270° 旋转和实时裁剪
- 定时提醒：支持临时提醒和每天提醒，语音播报和弹窗提示
- 本地推理：Linux x64桌面GPU语音及Qwen图文；Android语音可选OpenGL/Vulkan MRT4-FP16，LLM保持CPU。见[GPU推理说明](docs/usage/gpu-inference.md)。
- AI 助手：内置 AI 聊天助手功能（基于 OpenAI API）
- MMD 显示端：支持 MindAR/IMU 相机定位、独立重力锚点旋转、Ammo/刚体 XPBD 与风场、本地模型/VMD、相机动作和阴影参数；2026-10-02 功能已合入源码，待正式服务包发布。使用说明见 `docs/usage.md`。
- 独立 MMD-AR 网页：「动作 → MPL 动作」可粘贴已生成的 MPL，在浏览器编译为 VMD 后播放、下载或恢复原动作；支持 PMX，不调用 LLM。运行 `npm run build:web:mmd-ar-test` 生成网页，详见 `docs/usage.md`。
- 独立 MMD-AR 手动表情：「动作 → 表情」自动读取当前PMX的表情分类/名称，点击可组合，强度分别可调；清除后恢复VMD自带表情，不限于米娅模型。

## 外部依赖
- 语音生成：可使用 balcon 程序 （windows 系统）本地生成语音
- 语言模型：可使用 MNN chat （android 系统）本地运行

## Android RapidOCR 测试 APK

`3rd/tts-server/android-rapidocr/` 提供内置模型的图片 OCR 测试 APK，支持 HTTP 接口、网页手动上传图片和自动/大核/小核推理线程选择。构建与调用方式见 [`3rd/tts-server/readme.md`](3rd/tts-server/readme.md) 及 [RapidOCR 设计文档](3rd/tts-server/docs/design/android-rapidocr-apk.md)。

## 快速开始

### 安装依赖

```bash
npm install
```

### 启动服务器

```bash
npm start
```

### 访问界面

- 控制端：`http://<服务器IP>:8081/upload`
- 显示端：`http://<服务器IP>:8081/display`

## 项目结构

```text
web-mediacenter/
├── package.json                 # npm 配置
├── 3rd/                         # 第三方组件（各组件专属文档在 3rd/<名>/docs/）
│   ├── voice-display/           # Go 子显示端
│   └── voice-display-cs/        # C# 子显示端
├── subproject/                  # 子工程（各子工程专属文档在 subproject/<名>/docs/）
├── config/                      # 业务配置（json）
├── docs/                        # 主工程及跨端集成文档（design/spec/usage/task/todo）
├── res/                         # 统一资源目录（models/uploads/temp/certs）
├── skills/                      # 技能配置
├── src/                         # 分层代码主目录
│   ├── core/                    # 核心能力层
│   ├── framework/               # 基础设施层（含 AASC 与 Auto-Brain）
│   ├── external/                # 外部能力适配层
│   ├── scripts/                 # 工具脚本（测试/诊断/维护）
│   └── apps/                    # 应用层（服务端入口在 src/apps/server/boot/server-app.js）
│       ├── server/               # 服务端主程序
│       ├── web-mediacenter/      # Web 媒体中心
│       └── voice-display-node/   # Node.js 子显示端
└── node_modules/                # 依赖目录
```

## 文档

| 文档 | 说明 |
|------|------|
| [docs/design.md](docs/design.md) | 项目设计文档索引 |
| [docs/spec.md](docs/spec.md) | 项目实现文档索引 |
| [docs/usage.md](docs/usage.md) | 使用说明 |
| [docs/rules.md](docs/rules.md) | 代码规范 |
| [docs/todo.md](docs/todo.md) | 未完成任务列表 |
| [docs/self-test-results/](docs/self-test-results) | 自测结果归档目录 |

## 技术栈

- Node.js + Express
- WebSocket (ws 库)
- 原生 HTML/CSS/JavaScript

## 浏览器兼容性

| 浏览器 | 最低版本 |
|--------|----------|
| Chrome | 80+ |
| Firefox | 75+ |
| Safari | 13+ |
| Edge | 80+ |

## 许可证

MIT
