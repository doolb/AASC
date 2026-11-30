# 三角面 Token 识别与重拓扑伪代码

## 官方 MeshVAE → Qwen 接入实现规格（已确认，2026-11-28）

```text
已有声明：LLMBridge.encode_for_llm / decode_from_llm；官方 MeshVAE.encode / decode
新增定义：OfficialMeshVAEAdapter、QwenMeshModel、BridgeTrainingManifest
输入：网格 + 提示词；训练另需可信答案、资产分组与模型/数据指纹
核查容量、邻接度、预处理身份 → 官方冻结编码均值 → 缓存有效64维latent及mask
latent → 可训练输入投影（可选重采样，默认不压缩） → 几何软token
提示词/答案 → Qwen词嵌入；按显式顺序组合文本和几何token
构造attention_mask/position_ids/labels；几何及提示词位置labels=-100
语言骨干前向（冻结参数但保留输入梯度） → 答案交叉熵 → 只更新桥或指定LoRA
保存桥/LoRA + Qwen/codec身份 + 配置 → 重载一致性与错配拒绝
按基础资产独立留出 → 检验语言答案、几何输入依赖与替换/移除输入对照
未来几何输出：输出查询 + 目标latent/数量监督 → 冻结VAE解码 → 既有修复与独立拓扑审计
验收：先接口与语言对齐；未经训练不得宣称具备减面/编辑能力
```

日期：2026-11-28。状态：下列首版规格已实现并通过 CPU 原型自测；后续长期流程不代表全部已交付。依据 [设计](../design/retop-triangle-token.md)。

### 第一阶段实际入口（2026-11-29）

```text
qwen_mesh_run cache → OfficialMeshVAEAdapter.encode → 无pickle NPZ
qwen_mesh_run train → read_dataset(资产/源SHA隔离) → load_local_qwen → QwenMeshModel
QwenMeshModel.prepare → chat模板占位处分段 → GeometryInputBridge → 显式position/mask/labels
QwenMeshModel.forward → 冻结Qwen语言骨干保留梯度 → 桥/可选q_proj与v_proj LoRA更新
QwenMeshModel.save_adapter/load_adapter → 内容身份与权重哈希校验 → 独立safetensors
qwen_mesh_run ask → 必须加载训练增量 → 无KV cache的greedy回复
qwen_mesh_run evaluate → 原几何/移除/替换几何的答案NLL，语义正确率仍未验证
原LLMBridge双向接口保留；本轮不调用它生成网格latent
```

已验证官方人物817×64缓存、随机小配置真实Qwen3.5混合注意力反传与4步输入桥更新。全套首轮57项通过（含新增10项）；随后补充实际Qwen LoRA目标层梯度测试1项通过（11.58秒），合计覆盖58项，结果见任务记录。真实预训练Qwen语义训练未执行。

### 第一阶段实现约束

```text
编码CLI：只读显式官方副本/config/权重 → 验证已修正mesh.py → 校验全部源Python与权重SHA
规范化并按官方规则编码；显式seed的表面padding采样仅用于本适配器实例
源超过顶点/邻接容量 → 报错；保存latent、归一化信息、输入与topology张量SHA、codec身份
缓存为无pickle NPZ；重载校验有限值、非空、维度、codec身份；不携带源网格
语言模型：只从本地完整HF目录加载Qwen3.5语言骨干，禁止隐式远程下载
身份：配置/权重分片/tokenizer/chat模板文件SHA → 稳定model/tokenizer ID
输入顺序：chat user头与提示前缀 → 3D边界/有效latent → 提示后缀/assistant头 → 答案
单资产batch：不截断几何/文本；超出配置上下文则拒绝；顺序位置与mask全部显式构建
损失：仅答案与终止token位置监督；每个训练资产有asset_id、split，防重复输入跨组泄漏
训练：冻结底模，输入桥可训练；可选只适配显式线性目标的LoRA，不动输出桥
前向保留输入梯度，关闭KV cache；训练FP32或BF16；FP16训练本阶段拒绝
保存：新目录、safetensors仅桥与LoRA、身份/config/hash/训练摘要；拒绝错配及篡改
推理：greedy文本输出，先实现无cache完整前向以核对软token行为，报告速度限制
评估：保留留出答案NLL与移除/替换几何对照，不以loss代替语义正确性
自测：有效mask、标签边界、首答案梯度、底模冻结、LoRA/桥保存重载、上下文拒绝
真实Qwen类小配置随机权重仅作结构冒烟，与预训练Qwen语义验收明确区分
```


## 首版实现规格：ai-mesh（先于代码登记）

### 官方权重与预算能力核查（只读完成，2026-11-28）

```text
本地model.pth + config.yaml → 文件大小/SHA → 已登录官方LFS元数据比对 → 下载完整
weights_only + mmap → 检查mesh_model/denoiser_model张量组与dtype → 不运行模型
config.use_proj_cond_on_temb缺省false + 无条件投影权重 → --num_verts被加载器忽略
VAE路径 → 输入网格重建；不是面预算减面
DiT路径 → 高模表面采样3D点 → 条件生成latent → VAE decoder → 三角网格候选
实际面数/轮廓/非流形/孔洞 → 实测后判定是否可用，不从支持加载推断质量
严格预算 → 后续独立简化或训练数量条件；UV/贴图 → 后续烘焙
```

最新v2计划以 [MeshVAE论文复现伪代码](meshvae-paper-reproduction.md) 为准；官方申请已取消，简化版46M/133M扩容不再作为当前实施方案。旧规格保留用于解释现有v1代码。

### MeshVAE Colab 扩大训练计划（2026-11-28，待规模确认）

```text
官方访问申请 → 检查登录和实际表单 → 向用户收集缺失真实资料
用户资料 → 仅填网页 → 核对必填及提交后不可修改提示 → 等待提交确认
未提交/未获批 → 不宣称有权重访问权；仓库仅记录状态，不保存个人申请资料
```

```text
既有 MeshVAEConfig/train/evaluate → 独立大配置及Colab复现笔记本
原120/15/15划分 → 全部源元素编码 → 训练集GPU预检 → 从零训练 → val观察/选模 → test最终评估
模型维度改变 → 新权重身份和运行目录，不强行加载小模型权重
权重/latent/源码/数据SHA → Drive保存及核验 → 释放运行实例
官方 facebook/meshflow → config/weights权限核验 → 已获批才能下载加载，目录可见不等于可下载
```

具体规模、访问核查及验收见 [Colab训练任务](../task/2026-11-28_MeshVAE扩大与Colab训练.md)。尚未实现或启动。

### MeshVAE 既有数据集冻结测试（2026-11-28）

```text
读取此前 Objaverse 数据归档 → 校验归档 SHA256 与此前评估的样本 SHA256
固定肩甲 epoch-0200 MeshVAE 权重 → 校验身份 → eval + posterior mean
优先选择既有 val/test 划分全部样本，不重新训练、不改阈值或提取上限
逐件完整 prepare/encode/decode → evaluate → 保存每件失败及候选，不丢弃失败样本
保存 latent → 从磁盘独立载入 → 验证同权重解码一致；latent 不存原顶点和面
统计基础检查通过率、输出数量、坐标误差、连接及表面误差；基础检查不等于可用重建
分别报告参数量、FP32 权重文件字节、latent 大小；显存未经实测不推断
```

### 独立 MeshVAE 实现计划（2026-11-28，先于代码登记）

```text
已有声明 → Mesh/prepare/features/quality；旧 MeshCodec 与 checkpoint 保持原样
新增定义 → MeshVAEConfig、MeshVAE、独立模型/latent 格式 meshvae-v1
完整三角输入 → 规范排序/归一化 → 顶点/法线/邻接均值/度数 + 全部入射面特征
原顶点 token → 按 merge_ratio 分组补零并携带有效标记 → 合并线性层
合并查询对全部有效顶点交叉注意力 → latent 自注意力 → mean/logvar
训练 → 重参数采样 z；评估 → mean；KL 可预热，不能省略监督记录
z → 自注意力 → 分组拆分 → 交叉注意力 → 坐标/法线/mask/连接特征
顶点对特征 → 对称边 logits；三顶点特征 → 对称候选面 logits
真实边/面 + 负样本 → 平衡 BCE；坐标/法线/有效性 + KL → 联合训练
预测有效点 → 预测边 → 唯一三边环候选 → 面头筛选 → 根据法线定向
候选计数超限 → 明确提取失败；无自动补洞，无真值面推理输入
独立 checkpoint → 权重/config 身份哈希；latent → z + 变换 + 模型身份
无原件 decode → 自由网格 → 使用率/拓扑/坐标报告 → 保留失败
小网格有限梯度/重载/歧义/越界测试 → 从零单资产训练 → 肩甲实验
```

表面评估补充：双向各 1024 个面积采样点，分别到另一侧完整三角表面求最近距离；以点/三角分块计算投影与边段距离，避免点云采样间距形成误差底噪。输出均值和双向 P95 最大值，按源 bbox 对角线归一化；仍不是连续全表面的精确 Hausdorff。训练损失不经该离散提取分支反传。

本轮为自研受启发实现，不称官方 MeshFlow 复现；模型只训练自重建，不自动提供美术减面或预算控制。训练负采样只降低监督开销，不能截断输入网格。细节和执行记录见 [任务](../task/2026-11-28_独立MeshVAE原型与肩甲测试.md)。

实现细化：新增 `meshvae.py`/`meshvae_run.py`，`meshvae-small.json` 为 1,373,737 参数。53 维输入由 XYZ3、法线3、邻接偏移3、log(度数+1)1、入射面均值19、多频 sin/cos24 组成。合并比例4、latent 维32，组数为 ceil(V/4)；补零携带 mask，未将补位加入输入交叉注意力。新分支尚无旧模型可调 global 模块。

```text
总损失 → 20×坐标MSE + 0.2×法线余弦误差 + 0.5×mask平衡BCE
        + 边平衡BCE + 面平衡BCE + beta×KL
beta → 从目标权重/预热轮数逐步升到目标权重；默认目标1e-5、50轮
边输入 → 连接特征绝对差/乘积 + 坐标差平方 → 对称 MLP
面输入 → 三点连接特征均值/最大值 + 排序边长平方 + 双倍面积 → 对称 MLP
监督 → 保留全部正边/正面；小网格枚举负例，大网格近邻/伪三边环/随机负采样
提取 → 全部有效顶点对分块评分 → 阈值0.5 → 唯一三边环 → 面阈值0.5
法线均值 → 面朝向；无面数强填/补洞；超过100000候选时默认明确失败
checkpoint → safetensors + 配置/权重SHA身份 manifest；不保存优化器
latent → z + JSON元数据（变换/覆盖/模型身份），不含源点/面
```

新旧 checkpoint 格式分别校验，旧命令保持不变。训练入口目前是显式训练集重建，不自动创建验证集或声称泛化。

实测：32项CPU测试通过；四面体200步，自由重建与独立latent重载一致。肩甲200步完整训练/保存完成，但预测99509边、候选超过10万，明确 extraction_failed，没有候选网格；另存纯点诊断并标明无面。详细数值/版本见自研任务。此状态只说明实现和失败处理通过，不说明肩甲拓扑或泛化通过。

### 当前内部转换核对（2026-11-28，现有代码行为）

```text
输入三角网格 → 校验 → 顶点按坐标排序 → 重映射面索引
每面循环移动最小索引至首位并保留绕序 → 按面索引排序；不焊接/删除源元素
原坐标 → 减 bbox 中心 → 除最大点半径 → 归一化坐标；保存中心/尺度
每面 → 中心3 + 相对角点9 + 单位法线3 + log双倍面积1 + 边长3 → 19维
19维 → MLP → 面连续 token → 共享边邻域聚合；孤立点 → 独立 MLP token
latent_global 模式 → 可调 global 查询汇总 → 编码自注意力 → 全输入回传
全部上下文 → mesh 查询池化 → 几何 latent；large 为128×768
连续 latent + 感知特征 + 元数据 → NPZ 文件压缩；无离散码本，无原网格备份
latent + 数量条件 → 顶点/面查询跨注意力 → 顶点坐标与角点 logits
各面逐角点 argmax → 共享顶点索引；屏蔽该面内已选顶点
坐标乘原尺度并加原中心 → 输出三角网格 → 基础质量报告
```

精确全局模式直接在全部输入 token 上计算注意力；本批训练使用全局 latent 模式。数量来自编码端预测或受模式约束的显式预算；训练重建使用目标真实数量。没有高斯 latent 采样/KL、VQ 量化、扩散加噪去噪或真实 LLM 前向。归一化可恢复尺度，神经压缩和生成连接不保证可逆。

### 质量优化诊断与拟实施流程（2026-11-28）

MeshVAE 外部方法对照（依据 MeshFlow 官方论文/代码，非本地已实现）：

```text
顶点坐标 + 法线 + 邻接信息 → 几何位置编码 → 顶点 token
token 分组合并 → 读取完整输入的交叉注意力 → 自注意力 → 均值/对数方差
潜变量分布 → 训练重参数采样；重建可选择分布均值 → 连续 latent
latent 自注意力 → token 拆分/交叉注意力 → 坐标、法线、有效 mask、连接特征
连接特征对评分 → 判边 → 候选面恢复/定向 → 显式网格
坐标/法线重建 + 有效性监督 + 邻接对比损失 + KL → 编解码训练
独立 DiT → 学习生成该 latent → 已训练 decoder → 网格
```

mask 不保证三角面数量；边连接特征不等于空间坐标；三边环恢复有表示假设，须保留孔洞/薄层验收。单独训练 VAE 自重建不等于已训练预算重拓扑。

已执行的只读审计：

```text
已有声明 → medium/large 的候选 OBJ、既有 train/val/test 评估 JSON
新增定义 → CandidateAudit { 总顶点, 被面引用顶点, 总面, 唯一索引三角面, 范围比, 输入哈希 }
60 件 OBJ → 读取顶点/面 → 索引并集 → 使用率
每个面索引排序 → 三元组集合 → 唯一面数（忽略绕序）
同件已引用/全部顶点 → 各自 bbox 对角线 → 比值；不跨原始单位比较长度
6 份评估 → 数量分布 → 训练真值众数和预测常量分开记录
候选与评估输入 → 66 项 SHA256 → JSON 诊断报告
```

以下仅为改造方案，不代表已有代码行为：

```text
已有声明 → 全面编码、独立 mesh latent、decode、reconstruction_objective、refine
新增定义 → DecodeAudit { 数量来源, 坐标误差, 真值连接表面误差, 预测表面误差, 使用率, 合法性 }
固定训练子集 1/8/32 件与 global 档 → 同 seed/步数的结构对照
latent + 指定数量 → 预测坐标；latent + 预测数量 → 自由解码；分别计分
真值连接 + 预测坐标 → 可微表面坐标目标；只作训练/诊断
预测硬连接 + 预测坐标 → 实际表面评估；不可宣称梯度穿过 argmax
顶点查询 → 自注意力 + latent 交叉注意力 → 顶点表与特征
面历史 + 顶点特征 + latent + 用户预算 → 因果指针解码 → 三个共享顶点索引
候选掩码 → 同面不重复、无重复三角面、目标边约束 → 逐面更新历史
无合法选择 → 明确失败/预算未达；禁止填坏面凑数
训练用正确历史 → 验证自由历史 → 独立检查自交/顶点流形/开口与组件
latent 交换/清零 → 对比误差 → 验证对输入的依赖
旧权重/格式 → 原解码器；新架构 → 独立版本与身份 → 禁止混载
小样本通过 → 扩训练资产与独立新留出 → 恢复多 global 档 → 233M 实测
```

文件级计划和外部依据见 [诊断任务](../task/2026-11-28_三维Codec重建质量优化诊断.md)。当前未更改模型、损失或训练器。

### 十倍参数配置（2026-11-28，先登记）

```text
已有声明 → CodecConfig / MeshCodec / refine / 标准 checkpoint
新增定义 → large 配置：width 768、heads 12、encoder_layers 12、decoder_layers 9、FFN 比率 4
输出容量 → 保持 256 顶点 / 512 面；mesh latent → 128×768；global 档位保持五档
meta 设备建模 → 统计全部参数 → 233088782 / 23384846 = 9.9675 倍
独立新 GPU runtime → 校验源码/数据 → 全输入完整反向与 AdamW 更新预检
16GB 预算内且损失/梯度有限 → 重新 seed=42 从零训练 5 轮，每轮一个 global 档位
第 5 轮 → 五档已覆盖 → 标准 checkpoint / 评估 / Drive 逐文件校验
质量 → 训练/验证/测试自由解码；记录输出数量分布与塌缩证据，不修补失败
性能 → 实测峰值/时间；不外推真实高模，不把 5 轮与旧 20 轮作为等量消融
清理 → Drive 刷新卸载 → 终止本次 GPU session → 确认 No active sessions
```

本次仅新增配置与实验入口/文档，复用既有结构、损失、存储和训练核心。保留旧模型；不下载 Qwen，不安装依赖。大模型须从零训练，旧 23M 权重不能直接加载为 233M。

稳定性补充：初始 3e-4 预检第二步损失显著增大；只用最大训练资产、固定 global=1024，从相同 seed 初始化，依次比较 3e-5/1e-5/3e-6/1e-6 同输入更新前后目标，遇到下降档即停止，记录全部结果。最终训练使用该检查选定的学习率重新初始化；不以验证/测试集调该参数。

本轮实现与实测完成：新增 `large.json`，4 项深层训练测试及配置/meta 计数通过；真实大模型新增各块均获有限梯度。选择 lr=3e-6，T4 5 轮/600 步 464.88 秒，epoch-0005 重载逐张量一致；权重 932,418,152 字节，峰值 allocated 5.10 GiB / reserved 5.94 GiB。全部资产自由输出仍为 108 面，虽顶点数/坐标随输入变化，仍有严重收缩、重复面与非流形边，val/test 均 0/15 通过。92 项 Drive 文件校验、刷新卸载和 GPU 释放完成；只验收配置/训练/保存能力，不验收有效重建。见 [十倍扩展报告](../task/2026-11-28_三维Codec十倍参数扩展.md)。

### 当前优先：纯 3D 编解码再训练（用户后续校正，2026-11-28）

用户随后要求增大模型：新增可配置 encoder_layers/decoder_layers/ffn_ratio，旧配置默认层数 0 保持权重兼容。新实验拟 width=384、heads=8、mesh_latent_count=128、encoder_layers=4、decoder_layers=3、ffn_ratio=4，约两千万级参数，实际计数后记录。编码块增强全局特征，解码块从 mesh latent 交叉注意力重建；不复制源网格作为输出。先从随机初始化训练 20 轮，每 10 轮快照并评估，保持 120/15/15 划分；旧小模型仅作基线。模型扩大取代先前“旧权重继续 100 轮”计划。

```text
新配置 → 参数规模/显存预检 → 新模型从零初始化
编码额外层 → 全局 token 自注意力 + FFN；所有源面仍参与 gather/feedback
解码额外层 → 顶点/面 query 对 mesh latent 交叉注意力 + FFN
旧配置缺少新字段 → 层数默认 0 → 保留旧计算图/权重键
训练入口 → checkpoint warm start 或 config 从零初始化二选一
从零初始化快照 → 必须已覆盖全部声明 global_count 档位才发布
```

```text
LLM 实施计划 → 暂缓；当前不下载 Qwen 权重、不训练桥
旧 codec 完整权重 → 校验加载 → 新实验，原 checkpoint 不覆盖
完整输入几何 → 原 codec → 原坐标/连接/数量损失
解码顶点与目标 → 双向点集平方距离 + 包围盒上下界损失 → 抑制平均化收缩
每轮资产顺序 → 固定 seed 的局部随机生成器打乱；全局 token 档位按轮切换
每十轮 → 验证损失/几何指标 → 独立权重快照 + 历史 → Drive 副本校验
保存权重用于完整模型继续训练；明确不把新优化器 warm start 称为精确断点恢复
按验证集选择候选 → 最后一次测试集评估 → 自由解码/失败与保形指标完整记录
基线/新实验用同一评估损失及数据划分；不比较不同损失定义的训练总分
```

本轮代码文件：新增 `geometry_loss.py`、`refine.py`、`examples/medium.json` 和 `tests/test_refine.py`；更新 config/model/attention 的可选深层结构，保留旧训练 CLI 和旧权重加载。新训练支持从零初始化或显式全量 warm start，周期保存不包含优化器精确恢复；长期恢复任务保留。实测新模型 23,384,846 参数，本地 27 项测试通过。

```text
重建损失 → model.loss(return_prediction=true) → 同一次 decode 的预测
点集覆盖 → 全部预测/目标顶点的平方距离矩阵 → 两方向最近距离均值之和
范围约束 → minXYZ 的 MSE + maxXYZ 的 MSE
objective → original_objective + 10 × point_coverage + 2 × bounds
验证 → 真实数量条件损失；另按计数头自由解码 → 几何/数量/基本拓扑报告
保存 → epoch-NNNN 标准 checkpoint + history/validation；run.json 指向最小验证损失
数据审计 → train/val 内容哈希交集非空则拒绝；不使用 test 选择权重
```

本轮验收：27 项 CPU 测试通过；T4 20 轮/2,400 步 544.15 秒，选中 epoch-0020，完整权重重载逐张量一致。94 项 Drive 文件校验、刷新卸载和 GPU 会话释放完成。150 件自由预测均为 252 顶点/108 面，存在输出塌缩、重复面与非流形边；五档验证均 0/15 通过。这里只验收扩大配置、训练/保存/评估代码闭环，不验收有效重建或通用重拓扑。下一步需单独诊断输入条件依赖和连接/数量头，不把综合目标下降作为通过条件。完整数值见 [任务报告](../task/2026-11-28_三维Codec抗收缩再训练.md)。

### 真实 Qwen 闭环实现计划（2026-11-28，本次先登记）

```text
旧 codec checkpoint → 校验加载 → 可训练几何编码/解码模块
固定 revision 的 Qwen3.5 → 仅加载预训练文本骨干与 tokenizer → 冻结权重
全部输入几何 → codec 感知 token → 输入桥 → Qwen 维度软 token
软 token + 指令文本 + 可学习 mesh 槽位 + teacher-forcing 回答 → 因果 LLM
mesh 槽位隐藏状态 → 输出桥 → 独立 mesh latent → 原几何解码器
mesh 槽位位于答案之前；几何预测不读取 teacher-forcing 答案
回答标签 ← 从源网格计算的 V/F 事实；输入/槽位/填充均 mask=-100
几何损失 ← 原坐标/连接/数量损失 + 点集双向距离 + 轴向范围约束
训练损失 → 反传经过冻结 LLM → 输入桥/编码器；不得 detach/no_grad LLM
每轮 → 数值 checkpoint + 随机/优化器状态数值归档 + 历史 + 身份/数据 SHA
评估 → val/test 自由数量解码、事实文本生成、零/交换几何和指令变化对照
固定种子重载 → 输出一致；OOM/非有限梯度显式失败，保留已发布 checkpoint
```

新模块计划：`qwen.py`（真实骨干和因果输入）、`llm_train.py`（训练/评估/保存）、`geometry_loss.py`（抗收缩诊断损失），及 `tests/test_llm.py`。模型基线格式不变，LLM 训练独立格式并记录 codec/LLM/tokenizer/revision 身份。语义与高低模数据缺失，不伪造类别/部位监督；几何损失不保证拓扑合法。先运行 0.8B，4B 显存另测。

### LLM 训练链路校正（2026-11-28，待实现）

```text
已有声明 ← MeshCodec 编码/解码、LLMBridge 输入/输出投影、完整 checkpoint 身份
新增定义 ← 实际 Qwen 适配器、指令样本契约、任务损失/冻结表、梯度与留出审计
原高模全部三角面/孤立点 → 几何编码器 → 全局特征 + 局部几何证据
全局特征 → 输入桥 → 几何软 token
几何软 token + 指令 + 预算 → 真实 Qwen 前向 → 回答状态 + mesh 条件状态
回答监督 ← 同资产描述/问答；输入/填充标签屏蔽
mesh 条件状态 → 输出桥 → 条件网格解码器，结合局部几何证据
几何监督 ← 重建目标或已配准低模目标；合法性/表面/预算分别检查
对齐阶段 → 冻结 Qwen 权重，保留对输入的梯度；训练桥及必要几何层
任务阶段 → 按配置解冻 LoRA/输出桥/解码层；记录实际可训练参数
验收 → 实际 LLM 调用 + 梯度 + 保存重载 + 指令变化/几何交换对照 + 留出网格质量
监督不足 → 记录缺口；不伪造语义标签或宣称自重建已经完成 LLM 训练
```

本轮仅规格校正；当前 CLI 尚不支持上述完整训练。连续 mesh 输出槽位/局部特征条件接口需要独立实现；离散自回归 token 是备选，不能与现有连续桥混称。

### 首次真实数据 GPU 短训（2026-11-28）

```text
复用既有 train API；默认 CodecConfig；seed=42；epochs=20；lr=0.001
120 个训练资产按全部五种 global_count 轮换；val/test 各 15 件隔离
验证集：相同 seed 未训练模型基线 → 训练后给定真实数量的损失对比
自由解码：数量由模型预测，全部候选和失败报告均保存；不修补或挑选通过项
完整 checkpoint + history + 配置 + 环境 + 评估 → 独立 Drive run 目录 → SHA256 校验
仅执行结束保存；不宣称支持优化器恢复；完成后释放 GPU runtime
```

实际验收：T4 上 20 轮/2,400 步完成，覆盖五档；训练 122.774 秒，训练损失 7.917012→6.097749，验证基线 8.151434→6.830527。默认自由解码基础检查 val 2/15、test 0/15，失败项原样保留；不将该流程通过等同于几何质量通过。完整权重重载逐张量一致，78 个实验文件 Drive SHA256 校验通过，完整实验 ZIP 3,579,091 字节已校验并刷新卸载 Drive。运行目录与指标见 [任务](../task/2026-11-28_Colab三维Codec首次训练.md)。

### Objaverse 小批次与 Drive 数据流程（2026-11-28，已实现，本地验证通过）

```text
Colab CPU runtime → 用户授权挂载 Drive → 新建独立 ai-mesh/datasets 目录
固定 Objaverse 仓库 revision；按分片下载元数据，不下载全库
按许可白名单、静态资产、目标容量筛选；粗类别仅用于取样，不充当语义真值
下载有单文件/总量限制；成功原子改名；保留来源、作者、许可、SHA256
GLB → 严格读取三角索引和位置；应用场景节点矩阵/TRS/实例变换
镜像变换反转绕序；保留顶点及全部选定场景三角面，不自动焊接/删面/减面
不支持的压缩、蒙皮、形变、外部缓冲或拓扑 → 拒绝并记录原因
数值网格 → 原有 Mesh.validate → 实际容量检查 → NPZ（不含 pickle）
原资产 UID 与规范几何指纹去重 → 确定性划分 train/val/test
发布相对路径清单、逐资产溯源、拒绝报告、配置与容量统计
断线重跑 → 校验缓存 SHA256 后复用；未完成文件不作为成功缓存
Drive 保存数据归档；训练前复制到 /content，校验并安全解压
下载与转换无需 GPU；短训另行启用 GPU；不自动开始长训或付费
```

已新增：`ai-mesh/meshcodec/glb.py`、`meshcodec/objaverse.py`、`tests/test_dataset.py`、`notebooks/prepare_objaverse_drive.ipynb`。当前训练器仍只接收 OBJ/数值 NPZ；转换工具独立，原始 GLB 保留不变。

```text
GLB 同场景节点内共享 POSITION accessor → 共享顶点；不同节点实例 → 分别应用 world 变换
默认场景不明确 / 节点循环 / 非三角模式 / 稀疏或量化 accessor → 明确拒绝
文件缓存 → URL + SHA256 校验；单文件 8MiB，元数据分片 24MiB，本次网络总量 1GiB
元数据粗类别队列 → 按类别轮换候选，实际通过数量决定最终覆盖，不声称类别配额已满足
规范几何指纹 → 居中/缩放/六位小数、三角角点排序，另保留全部点集合；不修改原网格
相同指纹 → 去重；唯一指纹分组 → 固定 seed 随机划分约 80/10/10
训练清单 → 只写 source，不写粗类别、不伪造 target
不足目标数 → 保存可用子集但 complete=false / CLI 退出码 2
下载达到总预算 → 中断，记录已接受数量；重跑使用一致参数与已校验缓存
发布完成 → dataset.zip + archive.json SHA256；summary.json 作为发布结束标志
```

云端验收记录（2026-11-28）：150 件完成，120/15/15；CRC、归档与清单逐文件 SHA256、三份清单的 `read_dataset` 全部通过，模式仅 `reconstruct`，category/parts/details 监督均为 false。

```text
用户完成 Google 授权 → 实测 Mounted at /content/drive → 执行数据准备单元
读取 Drive dataset.zip → 复制到 /content → 校验/安全解压 → 逐份清单 CPU 预检
成功依据 ← 实际样本数和校验结果；不能只看下载进度达到请求数量
完成数据审计 → Drive flush_and_unmount → 释放 CPU runtime
数据准备阶段训练状态 ← 未启动；后续首轮 GPU 结果见本文开头；数据预检不能视为训练或泛化验收
```

```text
读取 OBJ（三角面）或数值 NPZ(vertices, faces)，禁止 pickle
检查有限坐标、整数索引、非退化三角形；非三角 OBJ 明确拒绝
按坐标排序顶点；面循环旋转保持绕序，再排序；保存正反源索引
用输入包围盒中心和最大半径归一化；配对目标复用输入变换
对全部面生成中心/相对角点/法线/面积/边长特征
共享边聚合邻面；孤立顶点进入单独点支路；核对全输入覆盖
精确全局模式 → 全 token self-attention，超过显式 token 上限报错
latent 全局模式 → 可配置 query bank + 分块在线 softmax，覆盖所有 token
两模式 → 全局上下文回传面；独立 mesh query 汇总为重建 latent
识别头 → 全局类别、逐面部位与细节；缺失监督不算损失、不声称已识别

解码器接收 mesh latent + 目标面数 + 顶点数，不读取源网格
固定容量顶点 query → 坐标；面 query → 三个共享顶点索引分类
目标面/顶点数来自训练目标或计数预测；可显式覆盖面预算
按三个角点依次屏蔽已经选择的顶点，避免同面重复索引
检查重复面、几何退化、非流形边；候选不合法即报告失败，不偷偷删面凑预算
首版不保证流形、动画布线、无相交；禁止把候选称为美术合格产物
仅声明 reconstruct；训练清单有 target 配对时另声明 retop_candidate
edit / generate / 贴图模式未实现，明确拒绝；容量上限只约束目标，不截断输入

训练清单 → source、可选 target、可选类别/源面部位/细节标签
CPU 逐资产预检并登记指纹；训练每次只加载当前源/目标，不把整个数据集常驻设备
无 target → 原网格自重建；有 target → 共享坐标系高低模配对
损失 → 规范顶点坐标、三角连接交叉熵、计数；可选有效监督 mask
每轮逐样本轮换全部声明的 global token 档；覆盖不到所有档禁止发布
有限训练损失 → 保存模型配置、支持模式、监督状态、权重及 SHA256
编码包 → mesh latent、感知向量、逆变换、预测计数、codec 指纹，无原网格
解码 → 核对编码包与 checkpoint 指纹/形状，再无原件生成候选
LLM 双向桥 → 可配置 hidden size / 底模身份 / tokenizer 身份
输入桥输出软 token；输出桥用 mesh queries 交叉注意力形成 latent
冻结 LLM 参数仍保留软 token 梯度；桥不等同于完成 Qwen 对齐
首版几何全量训练；可选指定基础 codec + LoRA rank/alpha
冻结基础参数 → 给线性层注入 A/B 增量 → 只优化增量
独立保存增量权重/目标层清单/基础 codec 指纹；推理显式提供匹配底模
基础身份、结构或目标层不匹配 → 拒绝加载；不合并覆盖基础文件
SQuadGen LoRA 不可加载到新架构；只支持一层 adapter，不隐式堆叠
```

首版内存边界：输入特征仍整体在设备内，注意力分块只降低中间分数峰值；训练反传仍保存计算图。不是磁盘流式训练或已通过 16GiB 的工程。无自动降档、截断或采样。

### 首版文件与行为映射

```text
底模阶段 A ← 完整参数训练；容量内网格 source，省略 target → 自重建
按基础资产划分 train / val，全部增强/细分版本跟随源资产划分
留出检查 ← 坐标/连接、无效面、数量、结构；不以训练损失下降代替泛化
底模阶段 B ← 全高模 source + 配准低模 target + 多预算配对 → 通用任务学习
当前脚本从完整权重继续全量训练入口 ← 尚未实现，不能把 LoRA 参数当作该入口
当前可执行替代 ← 从零混合自重建和配对样本做完整训练；分阶段延续待补
类别/部位监督 ← 仅对实际提供的标签计算；缺失不虚构语义
领域阶段 ← 底模通过留出验证后，匹配完整权重 + 领域配对 → 独立 LoRA
语言阶段 ← 已有 Qwen 底模 + 三维输入/输出桥对齐，不从零训练语言底模
```

```text
config.py → 结构、档位、容量、模式校验
mesh.py → 读取/审计/规范化/源映射、19 维几何特征、共享边聚合、基础质量检查
attention.py → 各头逐块维护最大值/指数和/加权和；数学上对全部 key 统一 softmax
model.py → 面/孤立点编码，全局汇总/回传，独立 mesh query，识别/计数/连接解码与损失
train.py → CPU 逐资产预检、每步载入源目标、各档轮训、可选标签 mask、梯度检查
           → CUDA 环境记录 allocated/reserved 峰值；CPU 运行该值为 null
storage.py → safetensors 和清单完整身份，检查全局档位已训练，数值 NPZ 无源几何编码包
lora.py → 冻结底模，线性层 A/B，基础指纹、目标层和增量键严格匹配
bridge.py → 底模/codec 身份校验，输入投影与边界，带 mask 的输出 latent 交叉注意力
cli.py → train / encode / decode / infer；无监督识别写未知；输出候选及质量报告
退出码 ← 0 基础检查通过的候选；1 输入或执行失败；2 已导出但基础检查失败
已有输出 → 拒绝覆盖；不支持模式 → 拒绝生成
tests/test_codec.py → 数学/梯度、覆盖、身份、LoRA、真实优化和无源解码回归
```

当前未实现项明确保留：全局几何分区/运动属性、Qwen 实际前向及对齐、语言生成器、UV/纹理、蒙皮动作验证、几何误差/相交/顶点流形检查、全局档位显存验收。候选的 `untested` 字段不允许将缺测解释为通过。

### 现有 CLI 的 Colab 操作流程

```text
本轮验证 ← Vivaldi 9222 当前账号，Colab 余额 0，T4 选项可用
公共示例设置 T4 → UI 明确已连接 GPU backend → 结束并释放测试 runtime
未执行 ← 数据下载、训练代码、Drive 授权、付费购买、GPU 显存测量
数据接入待办 ← 原 UID/许可/划分 → 格式转换 → 目标容量过滤 → 单模型数值文件 → 训练清单
容量判定使用目标顶点数与三角面数；源高模仍全量编码，不能误套输出容量采样
```

```text
上传独立源码 ZIP → 校验归档路径与完整性 → 解压至 /content/ai-mesh
检查 Python 与实际 CUDA GPU → 不可用则停止，不假定免费 GPU 固定型号
保留 runtime 的 CUDA PyTorch，准备轻量依赖
用户授权挂载 Drive → 数据归档复制到 /content 并解压
按原训练规格选择完整底模或 LoRA → 原 CLI 使用 device=cuda 训练
全部 epoch 完成 → 本地权重目录 → 复制到新 Drive 目录 → 校验文件 SHA256
LoRA 产物 → 同时保留匹配底模；新环境继续用原指纹验证加载
会话中断且未完成保存 → 当前版本不能恢复训练进度
```

此流程为操作说明，未新增 notebook 自动化、训练恢复接口或云端测试结果。

## 已有声明

```text
原件原则 ← 高模只读，处理使用副本
现有外观模块 ← texture-transfer.js、uv-unwrap.js
现有几何验证 ← Blender validation.py 的抽样距离检查
既有训练工程 ← squadgen-extension 的适配器保存/恢复经验；权重不可跨架构直接复用
硬件目标 ← 2080 Ti 22GB；计划峰值预算 16GiB；未验收
```

## 新增定义

```text
MeshInput { vertices, faces, cornerAttributes, components, transform, optionalRig }
SourceMap { sourceVertexIds, sourceFaceIds, sourceCorners, isolatedVertices, invalidElements }
TriangleTokens { center, relativeCorners, normal, area, edgeGeometry, adjacency, masks }
AttentionPlan { attentionMode, localBlockSize, globalTokenCount, precision, memoryLimit }
AttentionManifest { queryBankCapacity, supportedGlobalTokenCounts, defaultGlobalTokenCount, trainingCounts }
EffectiveConfig { requestedAttention, effectiveAttention, modelHash, validationStatus }
Coverage { validVertices, validTriangles, encodedVertices, encodedTriangles, isolatedCount }
Recognition { categoryScores, partScoresPerFace, detailScoresPerFace, uncertainty, sourceMap }
SemanticHints { validatedPartPriorities, sourceEvidence, optionalQwenVersion }
SemanticModelConfig { modelId, revision, precision, projectorVersion, adapterManifest }
DomainSupervision { domain, category, partLabels, motionType, availableLabelMasks }
MeshEncoding { perceptionFeatures, meshLatents, masks, inverseTransform, codecVersion, optionalContextRef }
CodecManifest { encoderHash, decoderHash, representationVersion, meshLatentCount, requiredContext, supportedModes }
MeshRequest { mode, sourceEncoding, languageCondition, targetTriangleCount, attributeRequirements }
BridgeManifest { llmHash, tokenizerVersion, codecVersion, inputBridgeHash, outputBridgeHash }
Budget { requestedTriangles, minimumStructure, featurePriorities, actualTriangles }
Candidate { sharedVertices, triangleIndices, sourceCorrespondence, optionalSkin }
Quality { geometry, topology, poseErrors, optionalBake, coverage, peakMemory, untestedItems }
AdapterManifest { architecture, baseHash, tokenizerVersion, taskHeads, projector, loraConfig }
```

## 操作流程

```text
读取原模型与指纹 → 原件记录
读取 AttentionManifest 与用户配置 → 请求配置
latent_global 模式缺省数量 → 使用模型声明的默认值；新模型拟为 256
按模式校验参数 → 正整数、支持档位、query bank 容量
exact_global 模式 → globalTokenCount 不适用，有效值设 null 并明确反馈
非法数量或模型不支持 → 返回原因及支持范围，停止任务
资源预检通过 → 固定 EffectiveConfig；预计超限则报错，不静默改档
latent_global 模式 → 从匹配的 query bank 取前 globalTokenCount 个 query
复制、审计并三角化 → MeshInput、SourceMap
将非法坐标与退化元素列为错误；保留原件；不静默丢弃
按组件与共享边建立邻接；孤立顶点进入独立点支路
按内存预算分块，保留重叠映射与每个原三角面唯一归属

逐块读取所有有效三角面及对应顶点 → TriangleTokens
对循环置换、尺度、面编号处理一致性 → 局部面特征
局部邻接注意力融合几何 → 局部上下文
累计原顶点和面覆盖计数；面积加权防止密集细分偏置

按 AttentionPlan 选择独立后端：
  精确全局 → 对所有面作两两注意力；资源不足明确失败，不悄悄改算法
  全局 latent → 分块 cross-attention 汇总所有面，维持跨块正确 softmax 归一化
  汇总完成后 → 全局上下文回传局部块，融合高分辨率跳连
将重叠块预测按源面映射融合 → 全部原面的 Recognition
核对 encodedTriangles 与有效面数；核对全部顶点已使用或明确隔离
低置信类别/部位写 unknown；不自动分配确定人体标签
输出类别无关的几何分区与运动属性；未知类别仍保留结构分析结果

可选 Qwen 路径 ← 结构化 Recognition 摘要与用户需求
读取 SemanticModelConfig → 主候选 Qwen3.5-4B，0.8B 作轻量对照
读取底模 hidden_size/tokenizer → 校验 projector 与 LoRA 清单；不兼容则拒绝加载
校验其输出字段、区域 ID 与优先级范围 → SemanticHints
部件命名必须关联已有几何区域及置信度；无证据的部件写未知
未训练三维对齐器时禁止把原始面向量直接当作语言语义
无 Qwen 路径 ← 直接使用 Recognition 与显式用户优先级

综合面积、结构、语义、动作证据、总预算 → 区域预算与重要性
在工作副本上建立合法操作候选 → 边折叠、翻边、重定位、局部重三角化
模型评分后由几何执行器检查共享连接、表面层、开口、翻面与相交
提交合法操作，更新局部特征及实际三角面计数
直到满足预算，或无合法操作，或资源/迭代额度耗尽
预算无法满足 → 输出明确失败与最接近合法候选，不伪报成功
输出 sharedVertices 与 triangleIndices → Candidate

存在绑定与动作 → 转移权重，用同一低模拓扑逐姿态验证
缺少绑定或动作 → Quality.untestedItems 添加动画未验收
请求贴图 → 从原高模与原图展开/烘焙，记录未命中与接缝
未请求贴图 → 输出几何与质量报告
记录底模、适配器、种子、配置、资源峰值和所有覆盖统计
```

## 训练与验证流程

数据来源核对见[资源目录](../ref.md)；以下接入流程尚未实现。

```text
读取来源清单 → 数据版本、对象 ID、许可、格式、是否有面连接、标签种类
核对文件大小/摘要及样本字段 → 已验证清单；网页可见不算已下载验收
仅点云数据 → 用于点教师/语言基线，面编码训练需另取匹配原网格
网格、语言、骨架按源 ID 匹配 → 验证坐标变换与几何对应，不按数组行号跨源连接
按身份与几何指纹跨来源去重 → 基础资产组
标记监督来源 → 真实配对 / 合成配对 / 骨权重弱标签 / 人工语义 / 生成描述
纯几何任务过滤不可观察的颜色/纹理描述；不输入数据集附带图片
缺部位/低模/动作标签 → 对应损失使用缺失 mask，不伪造完整监督
按基础资产划分数据 → train / validation / test
按人物、动物、家具日用品、装备、车辆机械等域统计覆盖与标注缺口
通用资产和领域资产分层采样；缺少的领域标注不由骨架索引冒充
同一资产的旋转、细分、扰动与合成高模留在同一划分
无配对几何 → 掩码/几何一致性训练；不能替代类别和部位标签
少量人工标注 → 冻结骨干训练类别、部位及细节头
模型输入缺失颜色时显式设 mask，并验证纯几何分布偏移
先测试几何教师或点编码融合基线，再决定训练面编码器
训练局部编辑策略时分开记录伪标签与人工真值
不同高低模顶点编号不构成对应；使用表面映射、几何及变形目标
仅在三维—语言配对可用时训练 projector，再评估 Qwen LoRA
缓存冻结几何特征；冻结 Qwen 参数但保留 projector 所需输入梯度
分别评估 4B、0.8B、无 Qwen 在各领域的收益、遗忘和资源占用
多档全局 token 模型 → 训练轮换不同数量并逐档评测，写入 AttentionManifest
固定数量旧模型 → 仅开放清单支持档位，不插值新增 query 冒充已训练
保存 AdapterManifest 与独立头；底模哈希不匹配则拒绝加载
比较精确全局、latent 全局、无全局和无 Qwen 消融
验证全输入覆盖、面顺序不变性、细分密度鲁棒性及留出类别
记录识别、减面、动画、烘焙各阶段通过状态；不得相互替代
```

## LLM 三维输入/输出与独立重建（待实现）

```text
读取跨类别原网格 → 全面覆盖的几何编码骨干
分支输出 → 感知特征、受重建监督的 mesh latent、源映射与逆变换
核对 globalTokenCount、meshLatentCount 与目标面数 → 分别记录，不互相替代
编码包与 CodecManifest → MeshEncoding

重建模式 → 由兼容解码器读取 mesh latent，恢复共享顶点和三角连接
独立重建验收 → 禁止读取源网格；检查未声明的上下文依赖
依赖上下文的模式 → 核对源引用/版本与必需几何，缺失则明确失败
验证几何、法线、连接、组件和细结构 → 重建报告

读取 MeshRequest 与 BridgeManifest → 核对模式/底模/tokenizer/codec 兼容
感知特征经输入桥映射 → LLM 模态序列；保存区域 mask 与引用
LLM 意图与训练得到的隐藏状态经输出桥 → 生成/编辑条件
生成模式 → 已训练的 MeshGenerator 预测目标 latent → GeometryDecoder
重拓扑/编辑模式 → 源上下文与预算条件 → 生成器或合法编辑执行器
未训练或未支持模式 → 返回 unsupported，不伪造网格输出
检查实际预算和网格合法性 → MeshResult
按属性声明执行 UV/贴图/蒙皮转移；缺失属性单独报告

训练阶段 ← 几何重建、识别、LLM 输入对齐、生成条件对齐、任务适配
冻结已验证模块后分别训练新模块 → 记录资源与兼容清单
独立测试输入理解与输出生成；不以识别通过替代几何解码验收
若增加离散 mesh code 输出 → 单独训练词表与语言输出头并声明版本
```
## 完整官方 MeshFlow 单资产候选测试（2026-11-28）

已授权执行的 VAE 诊断前置步骤：

2026-11-28 用户要求还原本次修改：当前撤销测试补丁的执行入口，以下修正及结果仅为历史诊断记录。

```text
核对本机官方mesh.py及test-source.zip中的源码SHA等于原始版本
停用本机apply_input_fix.py入口，保留脚本作为历史附件
将Colab补丁单元替换为撤销说明，不运行单元或启动新计算
释放对应临时会话，丢弃运行时测试副本；保留已归档原件/补丁/结果
后续默认使用官方原版；重新应用修正需用户另行指示
```

首次原版测试因padding输入坐标索引错误停止；以下最小修正已获用户明确授权并在Colab测试副本完成，逐点距离参考与7件输入构造通过，不改网络或原仓库：

```text
采样点所属三角形 → face_vertex_ids[P,3]
网格坐标[face_vertex_ids] → face_vertex_positions[P,3,3]
与采样点[P,1,3]计算平方距离 → distance[P,3]
沿三个顶点方向argmin → nearest_local_index[P]，值域0..2
按行索引face_vertex_ids → nearest_global_vertex[P]
断言距离形状和值域，并与逐点逐顶点参考计算比较
仅测试副本替换错误表达式；保留原版源码、报错日志和补丁
```

```text
已核验官方权重 + 干净参考网格 → 官方预处理与最多4096槽位拓扑
固定随机种子 → 构造相同拓扑输入 → posterior mean编码 → 按有效mask选择latent
相同模型解码 → 不补洞提取 → 保存latent和原始网格
肩甲分别执行FP16与FP32，固定seed的posterior sample作额外对照
审计面数/几何/边关联/绕序，并用正侧顶背斜五视图比较真正源网格
保留失败 → 与此前完整DiT候选比较 → 确定下一阶段建议
仅完成诊断，不自动把有缺陷候选当作监督真值或启动LoRA
```

已完成：7件输入共10组冻结VAE重建，真实边oracle 7/7面集合一致；FP16均值基础边连接/绕序检查4/7通过。肩甲FP16/FP32均值均多14条预测边，输出4631面、64条非流形边；采样模式仍有缺陷。详细指标与文件身份见任务记录。

```text
读取已保存的解码连接向量与源真实边集合
按官方space-time距离和默认0.6阈值重新计算预测边
断言重算边数与原推理报告一致
统计最小真边分数、最大假边分数
若最大假边分数 >= 最小真边分数 → 单标量阈值无法完全分离
仅记录诊断，不调阈值、不重新提取、不修补候选
读取预处理源表面和重建表面 → 各1024个面积采样点至对侧三角表面
记录平均/P95距离并按源包围盒对角线归一化；不是精确Hausdorff
保存结果、源码副本、最小补丁、原报错及102项SHA校验 → Drive备份 → 释放本次GPU
```

肩甲和锤子真假边分数重叠，因此下一步优先设计VAE连接/法线及图转面约束实验；不能保证单独DiT LoRA或Qwen解决这些问题。

后续训练路线草案（未实现、未启动）：

```text
干净参考低模 → 官方 VAE 编码 → 冻结解码 → 几何与连接验收
结合多样本/多种子生成对照，定位表示与生成问题
若参考重建已失败 → 优先调查 VAE 与提取器，不假定 DiT LoRA 可解决
若参考重建足够好 → 缓存目标 latent，冻结 VAE 与 DiT 底模
高模表面条件（或同一干净资产的表面条件）+ 噪声/时间 + 目标latent → flow-matching训练样本
DiT 自注意力/可选 MLP 的 LoRA → 更新适配器 → 保存底模身份及训练配置
按基础资产分割数据 → 自由生成留出集 → 比较保形、连接、面数与峰值训练显存
未来纯3D特征 + 指令 → 训练几何到Qwen的桥 → 训练语义到DiT条件的桥
预算/部位控制需显式接口及监督；缺失数量条件不能仅靠加载LoRA解决
```

连接缺陷只读复核：

```text
读取候选 OBJ 的三角面位置索引
对每个有向面边 (a,b)，以排序后的无向边作为键，记录方向和面号
统计每条边关联面数：1面边=1，2面边=825，3面边=35，4面边=2
关联面数 > 2 → 非流形边共37条，关联面号去重后共78面
仅对关联两个面的边比较方向：同向遍历共享边 → 绕序冲突共10条
保留原候选；不得把朝向修正视为连接合法性修复
```

```text
读取并校验官方发布包、固定版本源码与肩甲原件
在可用 GPU 上加载 DiT 和 VAE；不启动训练
固定随机种子 42，使用几何条件、4096 槽位、28 步和 FP16
调用官方采样与解码，关闭补洞，保存未经后处理的候选
用输入包围盒中心及最大半径记录归一化和逆变换
统计实际顶点/三角面、边界/非流形/重复面，生成同尺度五视图
OBJ 原件拓扑审计 → 读取原始位置索引，不把法线拆点当作源拓扑
分别统计顶点连通体与流形边面邻接岛 → 避免非流形造成的误判
面积采样点到完整三角表面 → 双向平均/P95误差，不宣称精确Hausdorff
校验结果归档后释放运行时；失败结果同样保留
```

执行完成，官方模型实现未改。原件 2302V/4600F → 287V/588F；37 条非流形边、1 条边界边，绕序不一致，顶点单连通；采样平均表面距离为源包围盒对角线的 0.3123%。生成成功与拓扑验收失败分别记录。执行参数、产物及资源验证见 [肩甲候选测试](../task/2026-11-28_MeshFlow肩甲低模候选测试.md)。
