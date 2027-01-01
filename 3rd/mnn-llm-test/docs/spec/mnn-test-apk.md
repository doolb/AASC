# 独立 MNN 测试 APK 伪代码

## 正式GPU语音库隔离

```text
独立MNN测试CMake → AASC_BUILD_GPU_AUDIO=false → 引用正式MNN桥
正式APK默认 → AASC_BUILD_GPU_AUDIO=true → 同时构建GPU语音库
独立测试不依赖GPU语音生成头文件，不把未使用的GPU语音库打入测试APK
共享Qwen Vulkan forward → 可选外部embedding/位置角度/deepstack；缺省参数保持原文本bench契约
位置角度 → 原有norm存储尾部；保持Adreno八个storage binding上限
deepstack → 仅模型实际提供且消费时逐层GPU注入；当前固定Qwen3.5四输入模型不启用
```

状态：2026-12-03仅Android范围已确定。源码、构建、独立安装和当前范围设备验收已完成，没有网页版。本版界面固定开启思考，关闭模式不作为已支持能力。

```text
已有声明:
  MnnLlmEngine，CpuCluster.detect，CpuTopology.policy，CpuAffinity
  固定MNN预编译包、正式CMake/JNI、同revision ThreadPool公开API
新增定义:
  TestRequest = text + imageFile + thinking + maxTokens
  SessionView = phase + status + output + metrics + cpu
  TestEngine = load / generate / cancel / release / description
  NativeTestEngine = 真实引擎适配 + 当前policy + 唯一owner + 绑核状态
  Controller = 单worker + 状态锁 + 每操作AtomicBoolean取消令牌 + 可空observer + closed
  BundledModelManifest = modelId + revision + 精确文件列表/大小/SHA256

构建:
  npm build:apk:mnn-test -> 子工程build.js
  固定MNN包校验 -> 模型来源9文件lstat/大小/SHA全部验证
  仅复制声明文件 -> 生成模型assets/可信清单/MNN许可证
  Gradle Sync白名单复制MnnLlmEngine/CpuCluster/CpuAffinity编译输入
  AndroidSourceSet.kotlin.directories加入生成目录，编译显式依赖Sync
  CMake本地wrapper -> add_subdirectory复用正式桥 -> 新增测试控制JNI
  JUnit + assembleDebug + assembleDebugAndroidTest
  APK包名/ABI/签名 + 包内9文件完整大小/SHA验证
  输出output/aasc-mnn-qwen35-test.apk与完整摘要/版本/源码元数据

模型准备:
  同进程所有准备操作共享安装锁
  仅清理qwen35-prepare-严格UUID命名的旧staging
  root缺失且存在同规则backup -> 恢复最近backup
  manifest内容摘要与ready标记一致，9文件存在且大小正确 -> 复用root，清理旧backup
  其他情况 -> 新UUID staging，逐文件流式复制并计算SHA/大小
  全部通过 -> 写ready标记 -> 旧root改名backup -> staging原子切为root
  切换失败 -> 恢复backup；成功后仅清理本安装器UUID backup
  finally删除本次staging；失败不发布半成品，其他目录保持
  模型目录包含独立.mmap缓存，9份可信输入不被UI改写

CPU与进程级线程池:
  默认big2 + little0；无大核默认little1；至少1个可用CPU
  policy = topology.policy(bigCount, littleCount, preferBigCores=false)
  本次start接纳policy快照；UI数值修改只影响下一次提交
  policy变化 -> worker先释放旧引擎再加载，顶层/mllm均沿用正式JNI的thread_num
  NativeTestEngine进程内唯一owner:
    另一个实例尚未退出 -> 拒绝加载，提示稍后重试
    释放owner的完整session后 -> ThreadPool.destroy清除旧容量/旧worker
    非owner释放 -> 不触碰其他实例的池
  固定模型power默认normal、cpuIds为空 -> 运行库线程池cache mask0
  加载后及生成前 -> 在原MNN池上enqueue短任务，参与的N个worker应用所选mask
  每个worker直接sched_getaffinity -> 返回tid/cpus/ok及实际参与线程数
  生成后验收只读查询原池，不按新线程/comm猜测，不把辅助/空闲线程算作参与者
  实际线程数不等配置 -> 报错；绑核失败 -> 显示系统调度降级
  测试JNI与固定ThreadPool.hpp仅在本测试包编译，正式源码/运行库不修改

Controller与请求:
  preparing/loading/generating/releasing或closed -> 拒绝重复提交
  start接纳 -> 分配独立取消令牌 -> 单worker准备模型/按需加载
  TestRequest为空 -> 仅准备或加载；其他情况进入generating
  图片由SAF复制为请求独占小文件；worker验证解码，缩至最长边1024内并转PNG
  messages = 一个user字符串，图片通过既有<img>私有PNG路径</img>协议传递
  UI固定enable_thinking=true，maxTokens传给正式引擎；不保存多轮聊天
  onChunk -> 检查取消令牌 -> 累计文本 -> 按thinking值展示 -> 节流更新observer
  本版UI固定true，直接显示思考输出；保留的false过滤器仅作后续基础，不承诺原生关闭
  完成 -> 若未取消再发布最终返回；取消后保留已经发布的正文，不显示迟到完整返回
  出错 -> worker释放引擎、清空loadedPolicy、报告error，允许重试
  手动release -> 忙时拒绝；空闲时单worker释放模型
  cancel -> 标记令牌；仅generating阶段在指针有效时调用nativeCancel
  close -> 取消、closed、observer置空；排队在推理返回后释放，再关闭executor
  MainActivity.alive校验 -> 旧界面销毁后丢弃迟到UI更新
  请求图片/派生PNG -> 各自finally清理；选择图片的副本不被运行中请求共享

统计:
  单调时钟 -> 准备/最近加载/生成起点至首可见输出/本次生成耗时
  Debug.MemoryInfo.totalPss -> 当前测试进程PSS
  native heap单列，不能与PSS相加；没有真实token级usage，不报告推测token/s
  worker内核允许CPU范围 + 实际MNN参与线程状态 -> 用于核对CPU配置

验收:
  Node模型打包白名单/缺失/大小/摘要/符号链接/路径穿越
  JVM状态串行/取消/同策略复用/变更重载/销毁隔离/异常重试/思考标签/安装恢复
  设备2大 -> 4大 -> 1大1小 -> 1小，再恢复2大
  每组短文本和真实MNN worker数量/亲和性；图片、思考开启、取消、取消后重跑
  原生流程files/device-smoke.json必须ok且8个case完整；不据此认定关闭思考成功
  最终APK另用ui_only=true验证实际界面固定开启、可见输出、统计/CPU及释放
```

AGP内置Kotlin目录配置参考：[官方迁移说明](https://developer.android.com/build/migrate-to-built-in-kotlin)。固定ThreadPool.hpp来源与摘要见app/src/main/cpp/vendor/README.md。


2026-12-03用户明确暂不处理关闭思考模式：本版界面固定开启思考，关闭入口禁用；不继续修复底层关闭思考。此前8项设备结果只作为生成/线程池/图片链路/取消验收，不把raw非空或过滤为空当作关闭思考通过。最终包补测界面默认开启思考及真实生成。


```text
完成验证 -> Node6 / JVM8通过；原生流程8步只核对可调用性/核组/取消
最终包界面 -> thinkingEnabled=true，output非空，绑核已应用，释放成功
最终包SHA -> bedc28901fe15f9e27bbc81f8d0e2bb943b21191948088e97180467ab2fff6bd
最终安装base.apk -> 与该SHA一致，显示屏2就绪
关闭模式 -> 用户要求后续处理，当前界面禁用关闭入口
```


```text
Token测速本轮结束:
  复用现有llm_demo/llm_bench及固定MNN/模型，不用字符或回调次数计数
  已有自然提示词预跑 -> 原生context输出32token，decode约10.67tok/s
  用户要求不再测试 -> 终止本轮driver及相同工作目录的远端benchmark进程
  恢复独立APK显示屏2 -> 保留日志，不自动追加测试
  计时边界 -> 原生decode，不包含模型加载/界面开销，不作为最终APK端到端吞吐
```


```text
原CLI forward(tokenIds) → 默认空外部embedding/位置/deepstack → 保留文本行为
正式forward(tokenIds, embedding, angles, optionalDeepstack) → GPU融合输入
固定模型无deepstack → 不执行该可选GPU加法
共享JNI load → 显式设置backend=cpu、visualBackend=cpu → runtimeInfo读取实际dump_config
```

## 桌面与测试工程共享 Qwen 加载器（2027-01-01）

```text
打开权重文件 → 获取有效大小 → Windows 创建只读映射 / POSIX 私有只读 mmap
关闭原文件句柄 → 模型持有视图 → 卸载时解除映射
文本和 ViT 初始化 → 筛选 Vulkan 1.1 独显或核显且具有计算队列
排序键 = (NVIDIA, 独显, 设备本地堆字节数)，选最大项，平分保留枚举顺序
```
