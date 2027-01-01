# Windows 服务端本地 LLM

按 desktop-gpu-inference 和 server-llm-media-search 设计与伪代码，适配 server-app、配置快照、控制端、DesktopGpuClient、原生 Qwen、构建及运行清单。复用现有网关，优先 NVIDIA，保留 Linux 和 Android 兼容性。预计 1 个工作日。

自测覆盖平台门禁、清单篡改、混合显卡排序、状态更新、交叉构建。Windows 实机检查核显与独显共存时的文本、图片、流式输出、启停释放与重连，记录预填充和解码耗时及显存占用。风险包括驱动、显存不足、WIC 编解码器缺失，实际型号与吞吐待实机确认。

## 验证记录

- Windows x64 交叉构建两次通过，PE32+ EXE 为 2,369,024 字节。运行文件和清单位于 src/native/gpu-inference/runtime/win32-x64，交付压缩包 build/desktop-gpu-win32/aasc-llm-win32-x64.zip 可解压到代码根目录，已校验包内文件和 SHA-256。构建输出不进入 Git。
- 服务端开关 8 项和 GPU 30 项均通过，含模拟混合显卡选卡。Windows 的位置计算与 Linux MNN 子图在 1、13、128 个位置且三轴不同的输入上最大绝对误差为 0。
- Linux 原生构建和 Wine 下的 Windows EXE 均使用 Intel HD 610 完成文本及图片推理。Wine 首次初始化超时，延长等待后收到 ready，返回北京，正确识别红色 PNG。该图片单次视觉编码约 4.12 秒，预填充约 8.49 秒。Linux 强制通用 v3 同样识别正确。以上数据不能代表 NVIDIA 性能。
- 关闭思考并固定温度为 0，询问“1+1等于几？只回答数字。”得到 1。原有 Linux 二进制、新 Linux 及 Wine 均能复现，未变更模型和采样逻辑。原生 Windows 的双卡、性能、网关释放、WebP 编解码器仍需实机验证。
