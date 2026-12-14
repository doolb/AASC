# Qwen生成训练伪代码

## 2026-12-07 接入复核时的运行路径

```text
训练 = 真实顶点数量提供阶段条件 + 默认16槽自反馈历史
目标 = 有效/填充latent的各组NLL + 文本数量交叉熵
自由生成 = 文本数量条件 → 自反馈生成完整latent → 冻结VAE决定有效槽及网格
生成条件 = 文字 + 预测或显式指定的顶点数
训练目标不含 = 解码后的有效槽、表面、连接及面数监督
当前入口没有 = 源高模几何条件、高低模配对、面数预算

小样本 = 读取最后权重 → 对参与训练的资产生成 → gate校验几何
整批 = 按真实历史验证loss选best → 首个val描述生成 → decode导出成功 → 流程completed
gate = 校验数量、点集距离、顶点使用率、重复索引/面、边关联和绕序
缺口 = 整批验证集缺gate，gate缺零面积和顶点邻域连通性判定

resume = 恢复已保存步数 → 仍有轮数及样本时进入优化步 → 递增步数 → 检查max_steps
缺口 = 已达总步数上限的重试仍会执行一次优化步
```

2026-11-30用户“可以，开始训练”已确认实施。实际训练输入采用AI形状描述候选103/14/13，保留来源。实施细化：
- 编码缓存保存原始完整z和mask，固定4096×64；独立v2格式拒绝识别v1混入
- Qwen语言骨干直接返回hidden，不计算几何位置的词表logits
- 右移输入 = 可训练起始向量 + 前4095个目标latent的投影；当前位置只监督下一个latent
- 高斯均值及有界log_std输出，NLL按有效/无效槽分别平均后加权；同时记录MSE
- 冻结底模FP16，LoRA/反馈/输出参数保持FP32；autocast+GradScaler，不用BF16
- 仅训练时启用非重入梯度检查点，推理用KV状态生成全部4096槽位
- 每个检查点保存增量、optimizer/scaler、随机状态和数据/底模/codec/配置绑定；last/best引用原子更新
- 首次完整优化步受16GiB分配上限约束；1/8资产过拟合检查通过才进入整批
- 缓存/采样/解码均不覆盖现有结果；失败输出诊断，不伪报训练成功
- 训练启动器依次执行1资产/8资产过拟合与整批20轮；小样本检查学习下降及16GiB峰值，失败停止后续阶段
- 整批每50个成功优化步及每轮末保存可恢复快照；逐步日志记录epoch/step/资产/损失/显存，完成后才写completed
- 验证子集仅限显式小样本预检，整批恢复全val；结束运行条件消融与自由生成，原始候选单独保存
- 起始软token用非零小随机值初始化，避免FP16线性注意力Q/K的零向量归一化奇点
- 非有限梯度跳过Adam更新，GradScaler降低scale重试同一资产；最多10次，仍失败则停止，不能推进step计数
- 独立环境固定支持带seed表面采样的trimesh版本，启动前补齐原测试小网格与根CLI资源

数据补充伪代码（2026-11-30）
- 读取AI逐件视觉标注，绑定原asset_id/source/SHA/split
- 从形状描述候选筛选条件文本，保留ai_visual_review来源与疑点
- 按原split重统计候选覆盖，不把原120/15/15当作过滤后数量
- 保留独立人工复核状态，不将AI标签作为人工金标准
- 先前标注阶段未训练；当前用户已确认实施，按下述流程启动GPU试训

已有声明
- 官方MeshVAE.encode / decode / extract_mesh
- load_local_qwen / GeometryInputBridge / LoRALinear
- 既有150件数值网格、资产SHA、train/val/test和名称元数据

新增定义
- 完整生成缓存：4096×64均值latent、有效mask、采样与归一化身份
- 几何生成器：latent反馈投影、起始向量、概率输出头、LoRA
- 可恢复状态：桥/头/LoRA、优化器、scaler、epoch/step、随机状态、配置与数据指纹

操作流程
- 检查独立GPU环境和设备占用 → 不终止其他任务 → 下载并校验预训练Qwen
- 原数值网格及AI视觉描述 → 保留资产划分和来源 → 官方冻结编码完整目标
- 完整缓存落盘 → 释放VAE → Qwen加载语言骨干并冻结底模
- 文本条件 + 起始向量/右移历史latent反馈 → 因果Qwen → 下一槽位高斯参数
- 目标latent的负对数似然 → 按有效/无效mask分别统计 → FP16缩放反向与有限值检查
- 梯度检查点、累积、优化 → 周期独立last/best快照 → 身份一致才能恢复
- 预检1/8资产与显存峰值 → 通过才运行103件首轮训练，14件val选模、13件test后置
- 推理只用文本和已生成latent → 完整4096步 → 官方VAE解码 → 原始候选审计
- 可选既有修复/合面 → 分别保存 → 不用源几何填答案、不把数量当面数预算
- 权重/数据/日志不入Git；异常保留诊断与已完成快照

状态复核伪代码（2026-11-30）：读取pipeline、progress末条时间与last → 查询实际训练进程/GPU → 交叉确认仍在推进；本次确认第3轮222步，不仅依赖running标记。

进度查询伪代码补充（2026-11-30 16:46）：从日志逆序取最近step及validation → 分开报告单样本训练loss和整轮验证均值 → 以已耗时/完成步数估算剩余，明确不包含生成评估；实测第8轮764步。

进度查询伪代码补充（2026-11-30 20:04）：比较当前验证均值与历史值 → 验证变差时明确报告，不按单样本loss推断质量 → 继续保留best指针作为结束后的评估输入；本次第16轮1582步。

进度查询伪代码补充（2026-11-30 21:05）：扫描已完成validation记录求最小均值 → 对照best与last指针 → 检查pipeline阶段及生成日志是否出现；当前最优第6轮、训练第18轮，不能将训练进行中写为生成测试已完成。

状态复核（2026-11-30 21:17）：按既有“进程＋日志时间＋step＋pipeline＋best/last”查询流程，确认第19轮1917步、生成阶段未开始；查询不修改训练状态。

首轮验收状态伪代码（2026-11-30 22:18）
- 读取full/summary.completed → 标记20轮训练完成，不把pipeline.failed误判为训练失败
- 读取条件对照 → 三种描述平均loss接近，记录文字依赖尚未验证
- 自由latent → VAE张量解码 → valid_count=3869 > 1024 → 保留decoded/report并停止面提取，不输出可用低模声明
- 保留best/last与失败产物 → 将待办转为生成质量诊断，不自动重训或提高容量

诊断伪代码（2026-12-01）
- 核对encode原始z → Qwen归一化/右移监督 → sample反归一化 → VAE mask>0 → 最后才检查提取容量
- 原始缓存直接decode作为基线 → teacher-forcing均值decode → 自由反馈不同temperature → 对照mask/数量/分段latent
- 真实Qwen逐步缓存与全前缀输出比较 → 若不一致先定位实现，否则检查多步漂移及训练约束
- 网络不可达时记录待验证，不把静态嫌疑写成实测根因；CPU重编码结果注明版本差异

CPU基线结果对应伪代码：原始长方体 → canonicalize/官方预处理8顶点 → 完整4096槽encode → 原始z直接decode → mask>0计数8、FP0/FN0；保留完整张量与版本身份，源模型不变，未提取面。

WOL与继续诊断伪代码（2026-12-01）：从已知IP邻居缓存取得MAC → 用户授权后经br0广播magic packet → 以SSH返回banner/hostname/GPU确认唤醒，不仅使用ICMP → 加载同一best及同一完整缓存 → 真实历史预测与64步缓存对照 → temperature0完整自反馈 → 释放Qwen后逐组VAE解码计数 → 原始和诊断产物分目录保留。

同环境诊断已执行：原始缓存z解码→8/78有效；真实历史均值解码→9/79，定位多出的槽为8/78；自主零温采样→4096有效且后续latent重复；原0.5温度→3869有效。给定同一生成历史整序列预测对照cached输出→记录每512槽数值差异，不将它当作无缓存重新自主生成。所有张量/日志/报告单独保存并按SHA校验。

## v2阶段条件及自反馈适应伪代码（先于实现）
已有声明：GenerationConfig/QwenGeometryGenerator、完整v2 latent缓存、增量身份及快照、官方decode/extract_mesh。
新增定义：GenerationConfig{count_loss_weight,history_rollout_steps}；QwenGeometryGenerator{count_head,stage_projection,padding_start,stage_output}；GenerationGate{count_error,chamfer,used_fraction,nonmanifold_edges,passed}。
- 校验完整连续前缀mask → count=sum(mask)，禁止不连续mask的数量解释
- 文本hidden（最后文本位置，不看几何）→ count logits → CE监督count-1
- 根据count与slot计算阶段/全局及局部进度特征 → 投影叠加到几何token和低维输出
- slot0用start；slot=count用padding_start；其余反馈上一个latent；都加当前slot阶段条件
- 训练：选择开头/边界/随机片段 → eval/no_grad真实前缀prefill → 连续自反馈K步 → 替换对应历史 → 恢复train模式 → 有梯度前向 → count CE + valid NLL + padding权重*NLL
- 推理：只文本prefill → count argmax+1（或明确用户顶点数） → 按相同阶段/交界规则生成全部slots → 元数据记录预测count与来源；不将目标mask传入推理
- 加载适配器：仅接受v2身份 → 校验语言/codec/完整参数与SHA；拒绝v1，不提供warm start；resume要求v2完整身份一致
- 门槛：原缓存decode参考 → 自由生成latent decode → 保存原始张量 → 数量超容量/错误则失败 → 原始连接提取面 → 统计点集距离/面与使用率/非流形 → 固定阈值判断，失败停止后续阶段
- 现有入口直接构造v2，不保留v1工厂或旧结构；磁盘旧结果不删除

用户最新约束覆盖上述兼容计划：明确“不用兼容旧的”。直接改qwen_generation.py及现有配置/测试为v2，删除双版本工厂、独立stage子类和v1 warm-start计划；旧适配器清单明确拒绝，不静默迁移。旧磁盘权重仅作历史证据保留。新增文件只需qwen_generation_gate.py；训练从预训练Qwen+新几何/数量/阶段参数开始，小样本设置单资产64步、8资产64步，逐阶段自由解码验收通过才进入整批。伪代码中的warm start/v1工厂条款废止，其余阶段/自反馈/门槛契约不变。

AMP自反馈隔离补充：no_grad自反馈结束 → 恢复训练模式 → 清除autocast权重转换缓存 → 执行有梯度主前向，避免复用无梯度转换结果而使checkpoint重算保存张量不一致；异常路径同样清理。真实CUDA FP16非有限梯度重试自测覆盖该路径。

验证与部署伪代码：tiny真实Qwen分别在rollout=0/4下中断恢复 → 对比连续训练所有增量权重 → CUDA FP16人工注入首轮inf → 降scale重试且只更新一次 → 全套回归 → SHA验证58文件 → 独立Popen DETACHED_PROCESS后台启动 → 交叉核对进程、step与GPU；现已进入single，后续仍按自由解码gate决定是否扩训。

执行核验：Linux全套→99通过/1 CUDA跳过；Windows全套→98通过/2已知旧后处理失败。读取single progress与last确认8步、快照000008-0008；当前train数量正确但val数量仍错，记录为试训进行中，不提前判定gate通过。

耗时查询伪代码：读取pipeline→failed；读取single summary→64步completed/808.875秒；读取gate report与堆栈→Mesh.export接口异常；查询GPU→0%；区分训练完成、验收异常、尚未开始的后续训练，再按实测每步耗时给条件估算。

官方提取接口修复伪代码（先于代码）：extract_mesh返回官方Mesh → 调用既有to_trimesh()（内部detach/cpu、process=False） → 导出OBJ、读取vertices/faces与拓扑；gate与decode统一遵循此契约，不新增旧版兼容分支。用仅提供官方接口的对象覆盖两个CLI路径，验证导出及几何统计，再使用已有自由latent独立重跑gate；不改权重、mask或提取阈值。

接口修复验证：decode/gate仅接受官方Mesh.to_trimesh契约的模拟对象→验证OBJ回读顶点/面不变与评分；真实GPU载入已有生成latent→原VAE decode/extract→官方to_trimesh→保存candidate→评分数量通过但形状/拓扑不通过→CLI返回1，保留失败结果，不恢复pipeline。

单资产续训操作伪代码：核验GPU空闲与64步last → 保存64步summary/run/last/best元数据 → 后台调用既有train(--resume,limit_train=1,validation_limit=1,epochs=128,max_steps=128,lr=1e-4) → 成功后读取最新last → 仅取原训练样本prompt生成完整latent → gate只把源缓存用于评分 → 无论通过与否结束本次单资产流程，禁止进入多资产；记录PID/日志/状态与独立验收目录。

续训启动核验执行：status=train/running + progress.step=65>64 + GPU利用率62% → 确认恢复后已执行真实优化步；后续仍按128步生成验收，不用独立val退化宣称训练资产效果改善。

128步状态核验：SSH重新认证后读取status/summary/audit/GPU → 确认训练128步completed、验收audit_failed、GPU0% → 与64步对照数量78→51、Chamfer0.39031→0.34779及非流形344→335 → 报告局部指标改善但整体仍失败，不自动续训。
