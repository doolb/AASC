# 独立 CPU TTS 服务伪代码

```text
用户补充只需晓晓 -> 保留当前单音色校验与模型复用
HTTP 文本 -> 异步英文转换与中文韵律 -> 有界编号分句 -> 原 FIFO
连接在前处理期间关闭 -> 撤销英文子进程 -> 不入队
worker 初始化预算与单次合成预算分别配置，短合成超时不得导致尚未 ready 的 worker 被误回收
```

```text
启动 -> 校验配置 -> 加载模型音素表 -> 创建有界 worker 池
每个 worker 启动 Python -> 内存解封装模型 -> READY
GET voices -> 返回实际支持音色的 success/data 数组
GET status -> 返回 engine=cpu、experimental=true、ready、本次实例标识、队列和 worker 状态
POST tts -> 校验文本/音色/速度 -> 前处理为编号 -> 进入 FIFO
无空闲 worker 且队列满 -> 503 JSON 错误
排队超时 -> 移除项目 -> 503 JSON 错误
连接关闭 -> 排队则移除，执行中则终止对应 worker 并恢复池
调度 -> 连续跳过已断连队首，直到取得有效请求 -> 单 worker 发送唯一 id、音素编号、每音素速度比例
worker -> 各句 CPU 推理并拼接 PCM -> 非零语速用 FFmpeg atempo 保持音高改变时长
语速比例按参考推导 max(1/3, 1 + speed/10)，仍需完整边界质量验收
成功 -> 校验 id 和 WAV -> HTTP audio/wav
执行错误 -> 固定错误 JSON，拒绝泄露底层授权或模型数据
超时/协议异常/退出 -> 失败本次请求 -> 回收 worker -> 重建 -> 调度剩余队列
关闭 -> 取消定时器/重启 -> 失败队列 -> 终止全部 worker -> 关闭监听
对照测速 -> 独立端口分别启动 CPU 和单 Wine 参考 worker
两端均等模型 ready -> 同文本预热 -> 记录 HTTP 完整响应时间及进程树 RSS
测速只生成忽略缓存中的报告，结束关闭两个服务，不更改 AASC 生产 URL
```

## 原资源前端增量

```text
服务初始化 loadPhoneTable -> 有界读取本机 ChineseToneData 小型资源，不导出词典
请求中文读音 -> 分组 -> 独立 DLL 第三声状态机 -> 原词对轻声 -> 编号
资源缺失保留明确有限规则；存在但损坏则初始化失败
全部合成继续走原常驻 CPU worker 和 FIFO，三项 HTTP 契约不变
私有词典/完整韵律质量未通过 -> 默认 Wine，CPU 继续 experimental
```

```text
初始化音素表 -> 绑定原英语词典/Huffman 与 LTS 决策树独立实现
请求英语 -> 兼容读法/词典/未登录词 LTS -> 原模型编号 -> 原 FIFO
正式集成自测增加原词典及未登录词句；以不可执行 eSpeak 路径验证覆盖文本的独立性
HTTP、语速、并发、断连、恢复和原客户端继续验证；完整质量未验收保持实验
```

## 原音节化消费（伪代码）

```text
前端资源初始化 -> 可选 EnUS 原音节化 -> LTS标签分音节 -> 现有请求FIFO与CPUworker
原分词独立模块不进入服务，等待原韵律组词通过；无新增HTTP契约或运行配置
75项普通/50次正式合成通过；完整质量不通过 -> engine默认wine
```

### 2026-12-06 前处理生命周期与真实模型回归伪代码

```text
createCpuService:
    table = 借入options.phoneTable或loadPhoneTable(modelDirectory)
    继续传递每个HTTP请求的AbortSignal到既有异步前处理
close:
    abort所有前处理控制器；await pool.close()
    if table由本服务创建: await frontend.closePhoneTable(table)
    关闭HTTP；借入表保持由原调用方管理
真实模型回归文本追加：
    很难、难啊、我很、今天下雨明天天晴、一不小心
    今天天气很好欢迎来到这里、长句“我们正在测试…”
    复用原队列/并发/断连/强杀/客户端回归，不以机制通过声称音频等价
```

```text
真实模型回归同时覆盖99字/99词和127字/127词边界
    确保完整汉字路径经过现有HTTP及CPU worker，不因64词保护退回或拒绝
```
