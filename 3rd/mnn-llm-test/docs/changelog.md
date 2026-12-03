### 独立 MNN 测试 APK

- ✅ [2026-12-03] 完成独立Qwen3.5 0.8B蒸馏版Android测试APK，包名com.aasc.mnntest，支持文本/图片、本地核数配置、流式生成/停止/释放和进程内存/阶段耗时统计。本版固定开启思考，关闭模式按用户明确要求留到后续；没有网页版。
  - 新增`3rd/mnn-llm-test`工程及固定9文件模型清单；复用三个主工程Kotlin文件与正式CMake/JNI，本地测试JNI负责无会话时清池、直接绑定并核对实际参与的MNN worker。可信模型文件内置且逐文件SHA校验，APK/模型/中间产物不提交Git。
  - `package.json`新增`build:apk:mnn-test`和`test:mnn-test`。Node6/6、JVM8/8通过，APK包名/arm64-v8a/签名/包内9文件摘要验证通过。2大、4大、1大1小、1小的线程数/亲和性及原生生成、图片链路、取消/再运行已验收；该原生流程记录不作为关闭思考或总体准确率证明。
  - 最终APK版本1.0.0/code1，产物`3rd/mnn-llm-test/output/aasc-mnn-qwen35-test.apk`，544,890,120字节（519.65MiB），SHA-256 `bedc28901fe15f9e27bbc81f8d0e2bb943b21191948088e97180467ab2fff6bd`；构建HEAD92857b21、gitDirty=true。
  - ADB192.168.1.6:5555独立安装，最终base.apk摘要与本地一致，显示屏2启动。最终包通过真实界面默认开启思考、16token短生成、CPU/内存/耗时显示及释放按钮验收：模型准备 51ms · 最近加载 1314ms；首可见输出 2213ms · 本次生成 6023ms；本进程PSS 628.7 MiB · native heap 158.6 MiB；工作线程允许CPU 4-5。这是单次短样本，不是性能均值/峰值或准确率。
  - 对应design/spec/task/usage/self-test同步，完成的APK事项从todo移除；仅保留明确延后的关闭模式。生产Android源码未修改，Offline出包状态保持原值。

### 方案阶段记录

### 独立 MNN 测试工程

- ✅ [2026-12-03] 完成Qwen3.5 0.8B蒸馏版独立测试APK的代码依赖、模型文件和构建入口核查，并写入design/spec/task草案。
  - 方案待用户确认，代码、package.json及APK尚未生成或修改；默认直接引用现有MNN引擎/JNI，内置固定9份模型文件。

### Token速度观察

- ✅ [2026-12-03] 按用户指示结束本轮token测速，结束本轮测速进程并恢复显示屏2测试界面。
  - 复用既有MNN原生工具和相同模型/运行库；已有自然提示词预跑原生计数为32token、decode约10.67tok/s。该值是原生引擎单次观察，不是APK端到端吞吐或长稳结论。日志保留在tmp/mnn-token-speed-20261203；不新增继续测速事项。
