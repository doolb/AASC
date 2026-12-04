# Wine TTS ONNX 内存探测伪代码

```text
准备独立临时运行目录，使用符号链接引用现有 Wine worker 和运行库
原 ONNX 运行库以备用名称链接，放入诊断代理
代理加载原运行库并转发 OrtGetApiBase
复制 SDK 请求版本的 OrtApi 函数表
包装 CreateSessionFromArray，记录模型字节数并将字节写入诊断目录
调用原函数并保留结果，不改变其他函数和服务默认行为
跟踪首个会话，在 Run 时检查输入 tensor 类型、形状及边界
仅在显式启用诊断时保存首个会话的一次真实输入，原 Run 始终继续执行
向独立 worker 发送一次中文合成请求
合成完成后检查响应和音频字节数
通过 ONNX 解析捕获文件并检查模型、输入输出及自定义算子
使用标准 ONNX Runtime 尝试创建 CPU 会话
将同一组输入分别交给 CPU 与 Vulkan WebGPU 会话
校验输出形状和数值，并根据 profiling 报告实际 GPU/CPU 节点
GPU 推理在独立的 microsoft-tts-vulkan-test 项目中进行，不接回 Wine
报告捕获结果和 GPU 可行性，未经验证不得声称已启用 GPU
```

诊断目录仅用于本地实验；不得提交提取的模型或日志。SDK 没有调用内存会话接口时明确报告未捕获。

实测：OrtApi 版本 15 调用三次内存会话，模型分别为 2253765、740687、2397186 字节；中文 WAV 133846 字节。首个会话捕获的真实输入宽度为 54。第一个模型可创建 CPU 会话，后两个模型存在 `test.customop` 流式算子而无法由标准运行时直接加载。独立测试已验证编码器 GPU，Wine 服务未接入 GPU。
