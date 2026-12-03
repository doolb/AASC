# 自测结果

日期：2026-12-03。当前Android范围验收完成。关闭思考和网页版均未纳入本版交付。

```text
npm run test:mnn-test -> 6/6通过
  可信清单、额外文件隔离、缺失、大小、SHA、符号链接、路径穿越
npm run build:apk:mnn-test -> 构建成功，JVM8/8通过
  复用/切核重载、串行/重复拒绝、取消/迟到返回、加载期取消、销毁隔离、准备失败重试
  思考文本过滤器单测不等于底层关闭思考已成功
  首次校验/复用、损坏拒绝、准备中断staging清理、backup恢复和非受管目录保留
  APK包名、arm64 ABI、签名、实际9文件大小/SHA验证通过
```

原生设备流程：2大、4大、1大1小、1小；直接检查同一个MNN线程池参与计算的worker及实际CPU集合。图片输入/生成、思考开启、取消及取消后再运行均可调用；8步记录完整。原生请求包含关闭标志的实验，但模型仍返回思考，故不把这些raw输出认定为关闭模式通过，也不以此判断总体准确率。

| 选中CPU | 实际参与线程 | 加载ms | 原生生成ms | 进程PSS MiB |
|---|---:|---:|---:|---:|
| [4, 5] | 2 | 1476 | 4647 | 649.8 |
| [4, 5, 6, 7] | 4 | 1075 | 4826 | 649.8 |
| [0, 4] | 2 | 1135 | 6684 | 646.4 |
| [0] | 1 | 2181 | 43613 | 636.9 |

上表来自早期原生流程包SHA `228afed341d350c59250637f51db48de9f141d9244330da8cebccfb6e196b736`，单条16token上限的短样本；实际输出不等长，不作为tokens/s、缩放效率或峰值报告。最终包只改变界面固定开启及增加界面验收，MNN/JNI/模型字节保持。

最终APK SHA：`bedc28901fe15f9e27bbc81f8d0e2bb943b21191948088e97180467ab2fff6bd`。通过真实界面按钮运行（ui_only=true），核对默认开启、正文可见、绑定CPU/线程数、阶段耗时、进程内存和释放按钮，安装base.apk摘要一致，显示屏2就绪。

```text
模型准备 51ms · 最近加载 1314ms
首可见输出 2213ms · 本次生成 6023ms
本进程PSS 628.7 MiB · native heap 158.6 MiB
工作线程允许CPU 4-5
```

日志/结果位于tmp/mnn-test-20261203/：node-tests.log、build-thinking-on.log、device-smoke-final.json、ui-instrument.log、ui-smoke-final.json、installed-package-final.json。长时间连续生成、热降频及总体准确率没有测量。


## 共享内核正式集成回归（2026-12-03）

Node测试6/6通过。原vk_llm CLI默认参数不传外部embedding/位置/deepstack，继续作为文本数值对照；主工程GPU图文及Android CPU运行配置另在主工程设备测试验证，不把独立APK旧产物当作本次新APK。
