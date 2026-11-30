# Retop 变更日志

### 本地版本状态检查

- ✅ [2026-11-30] 检查提交后的工作区；按本地origion/master引用，master领先1次提交7fd90870（未fetch验证远端最新状态）。
  - MeshVAE/Qwen及合面代码无剩余改动；其他项目代码、旧CSI删除、配置、日志、权重和临时产物仍未提交。本轮仅检查和更新记录，未暂存、提交或推送。

### 远端 GPU 检查与源码同步

- ✅ [2026-11-30] 按用户指定连接192.168.1.101，将138份源码/文档同步到I:/ai/retop-qwen-20261130，逐文件SHA256校验及纯标准库合面CLI帮助检查通过。
  - RTX 2080 Ti 22528MiB，检查时空闲21501MiB；Python3.11.18、torch2.8.0+cu126、CUDA12.6，小型FP16矩阵前反向梯度有限；不代表完整训练峰值验收。I盘剩余14360363008字节，现有环境缺Transformers，未安装依赖或启动训练。
  - 用户要求后续不保留远端SQuadGen；当前Python环境位于该目录，待独立训练环境就绪后清理，本轮先提交MeshVAE/Qwen与合面源码和文档，不纳入模型、日志、数据集或测试产物。

### Colab 当前资源检查

- ✅ [2026-11-29] 通过Vivaldi实际检查登录、笔记本及T4分配；Colab返回usage limits，当前不能连接GPU。
  - 新建retop-colab-check-20261129.ipynb并保留诊断代码，更新usage、design、spec和todo；未得到GPU或CUDA测试结果，未重新挂载Drive、购买算力、安装依赖或训练。

### 无 DiT 生成训练资源评估

- ✅ [2026-11-29] 核查Qwen0.8B/4B官方配置、训练内存组成与现有代码，记录16/22GiB目标的显存预算及验收草案。
  - 区分LoRA/QLoRA与全参数训练，明确缓存完整latent、冻结VAE、低维输出、混合精度及检查点等前提；当前代码未具备这些生成优化。仅文档和估算，未启动训练、安装依赖或宣称GPU峰值已验证。

### MeshFlow 局部合面与 Qwen 无 DiT 生成方向

- ✅ [2026-11-29] 实现CPU三角面合四边面后处理，生成路线按用户要求改为Qwen自回归latent→MeshVAE，不使用DiT；后者尚未实现训练。
  - 新增quad_postprocess.py、quadify_meshflow.py、test_quad_postprocess.py及design/spec/usage/task文档；meshcodec/__init__.py延迟加载训练类，使合面CLI可在python -S标准库环境执行。保留原OBJ坐标/角点属性、来源配对及异常区域，独立混合OBJ和报告拒绝覆盖。
  - 完整82项通过（134.81秒）；第一次全套进程收到SIGTERM，随后限制线程重跑通过。原结构修复及官方模型保持不变。
  - 已修复肩甲4600三角面→4546三角面+27四边面；旧DiT候选588三角面→580三角面+4四边面。顶点、三角等价数及原有问题集合不变，OBJ回读和两组五视图检查完成。合面率低且未验证动画，不称作完整重拓扑或渲染减面。

### Qwen 生成与 MeshFlow 四边化方案

- ✅ [2026-11-29] 核对文生/图生3D扩展与输出合面可行性，补充design/spec/todo。
  - 明确原版DiT依赖网格/点云几何条件及可选DINOv3图像条件；当前识别桥不具备生成能力。记录解码修复后近矩形合面、属性保护、混合面与三角等价数验收方案。本轮仅文档，未修改代码、模型或运行训练/合面测试。

### MeshVAE 与 Qwen 类别及部位识别

- ✅ [2026-11-29] 实现整模型类别和原OBJ每顶点部位识别的预检、联合训练、预测及留出评估。
  - 新增qwen_recognition.py、三个标注示例和test_qwen_recognition.py；扩展official_meshvae_adapter.py原v行映射、冲突校验与容量检查。保存桥/可选LoRA/部位头及标签和身份，增加类别混淆矩阵、部位mIoU/覆盖率和几何对照；同步design/spec/usage/task/goal。
  - 新增8项均通过，真实8333人形817个源顶点预处理映射覆盖100%。完整66项首轮65通过、1项旧修复返回no_feasible_solution，原代码单独复测通过，原因待调查。语法与差异检查通过；未下载底模、未启动真实识别训练，既有结构修复和官方源码不改。

### MeshVAE 与 Qwen 第一阶段

- ✅ [2026-11-29] 实现官方MeshVAE纯三维输入接入Qwen3.5语言骨干。
  - 新增官方适配/数值缓存、输入桥、可选语言LoRA、身份绑定与增量存储，以及cache/train/ask/evaluate命令；补充独立依赖、配置、清单、自测与使用文档，既有结构修复保留。
  - 原47项及新增11项全部通过（全套首轮57项＋追加真实Qwen LoRA梯度1项）；真实官方人物缓存817×64接入随机小配置Qwen完成4步桥更新/保存。未下载或训练预训练Qwen，不宣称语义理解或低模生成完成；数据与权重不进入Git。

### MeshVAE 与 Qwen 接入方案

- ✅ [2026-11-28] 核查现有通用桥、官方64维latent与Qwen语言骨干inputs_embeds接口，记录分阶段接入方案及文件范围。
  - 更新design/spec/todo/task；本轮仅文档，代码、模型与实验结果未改，未训练、未新增测试结论。正式实现待用户确认具体方案。

本文件记录本子项目后续变更。早期 Retop 日志仍保留在主工程历史 changelog 中，本次不迁移历史内容。

### 纯 3D 识别与预算重拓扑

- ✅ [2026-11-28] 整理三维 codec、MeshVAE 与 CPU 角色实验源码，准备纳入 Git。
  - 将已验证的 CPU 推理、诊断、评估脚本及配置/来源清单整理到 `ai-mesh/experiments/meshflow-public-characters/`，补充独立重跑说明与缓存忽略规则；保留通用结构修复模块及失败验收记录。
  - CPU 回归 `python -m pytest -q tests`：47 项通过（103.22 秒）。权重、下载角色、推理产物和归档保持外置，共享文档只提交本次 AI 相关内容。

- ✅ [2026-11-28] 本地CPU完成官方MeshVAE人形8333重建和既有结构修复对照。
  - 新实验 `cpu_inference.py` 以mmap/strict assign加载官方VAE，FP32、2线程；Celeron3865U实测加载/校验101.31秒、编码解码113.34秒、面提取1.03秒，总219.39秒，进程峰值2136.34MiB。支持独立权重和输出路径，不覆盖GPU结果。
  - CPU输出1713面，结构修复1636面仍3个顶点link非法，判失败并保留；修复/评估16.64秒。增加CPU/GPU对比报告及五视图，运行成功不等于拓扑正确，完整DiT未作CPU验证。
  - 交付 `/mnt/meshvae-public-characters-reviewed-20261128-v2.zip`（9,050,736字节，189文件，含代码/网格/报告，不含权重），14对OBJ/GLB及19源文件、60原GPU结果SHA校验通过。明确CPU/GPU未缓存相同padding张量，不能将输出差异只归因于精度或设备。

- ✅ [2026-11-28] 完成RigNet公开角色5件官方MeshVAE重建和3件封闭修复对照。
  - 下载并审计官方quick_start全部17个OBJ，推理前固定不同形体；保存来源提交/SHA、原件、预处理、张量、候选与五视图。原始结果60文件校验通过，Colab T4会话已终止。
  - 3件封闭角色仅四足角色恢复全部参考面且通过结构检查；人形和圆体各残留4个非法顶点link，标记validation_failed并保留；2件开放输入不强制封口。5件原始重建平均表面误差约包围盒对角线0.1311%–0.1887%，不代表拓扑或动画合格。
  - 新增实验design/spec/task，更新索引/ref/goal/todo；通用修复代码及官方仓库未改，仅经go确认在新实验副本应用输入坐标索引修正。结果目录 `ai-mesh/outputs/meshvae-public-characters-20261128/`，无训练、无DiT生成、未提交Git。

- ✅ [2026-11-28] 按用户批注明确保留解码后的结构约束提取修复。
  - 保留 `meshflow_repair.py`、`repair_meshflow.py`、自测及结果；同步 design/spec/todo/goal 的保留范围，纠正 goal 中容易混淆输入补丁与输出修复的描述。本轮仅更新文档，无代码变更、无新增测试结果；此前撤销的输入补丁仍停用。

- ✅ [2026-11-28] 实现官方MeshVAE解码结果的独立结构约束提取修复。
  - 新增 `ai-mesh/meshcodec/meshflow_repair.py`、`ai-mesh/repair_meshflow.py`、`ai-mesh/tests/test_meshflow_repair.py`：有限候选、定向面/边闭合约束、顶点link审计、独立进程硬截止、失败保留与拒绝覆盖。新增使用文档/README链接，15项针对性自测通过。
  - 7件10组CPU复测127.90秒，全部通过基础结构检查；8组参考面集合完全一致，2组肩甲采样存在局部对角线翻转。肩甲均值64条非流形边清零，圆柱恢复2面，锤子4条非流形边/29条绕序冲突清零，原4件正常样本不改连接；坐标不变、无训练。
  - 产物在 `ai-mesh/outputs/meshflow-structured-repair-20261128-v2/`，保留OBJ/GLB、五视图和审计；旧诊断102项SHA全部一致、官方仓库未改、输入补丁仍停用。更新goal/design/spec/task/todo，开放表面、自交、人物动作与DiT候选泛化保留待办，不把基础检查通过当作通用成功。
  - 20对OBJ/GLB导出重载通过；97项结果文件及ZIP完整性通过，本机交付 `/mnt/meshflow-structured-repair-20261128.zip`（10,715,696字节，含代码与既有解码输入，不含底模权重）。本轮未上传Drive或Git。
- ✅ [2026-11-28] 完成MeshFlow结构约束提取修复的源码核查与文件级方案。
  - 定位官方全三边环提面及逐面朝向规则，计划独立模块/入口/自测，CPU复用已有解码输出；明确封闭模式、有限候选、结构约束、失败保留和无参考连接泄漏。新增design/spec/task并更新索引/todo/goal，已有环境SciPy MILP可用；尚未实施修复、启动推理或训练，等待项目规则要求的具体方案确认。
- ✅ [2026-11-28] 按用户要求还原官方MeshVAE测试修正。
  - 官方仓库和测试源码包对应文件SHA均匹配原版；停用 `apply_input_fix.py` 本机入口及Colab补丁单元，保留诊断快照、补丁、结果与日志作为历史附件。更新goal/design/spec/task/todo，不启动训练或继续改模型。

- ✅ [2026-11-28] 完成官方MeshVAE冻结重建诊断，并按授权最小修正测试副本的padding坐标索引。
  - 仅Colab测试副本 `meshflow/utils/mesh.py` 改为先按顶点编号读取坐标；逐点距离及7件4096槽位输入验证通过。保留原报错、原/修正源码和补丁，原仓库、权重与旧候选未改。
  - 7件输入10组重建；真实边oracle 7/7恢复原面，FP16均值基础连接/绕序检查4/7通过。肩甲FP16/FP32均值均4600→4631面、64条非流形边；肩甲/锤子真假边分数重叠，单阈值不能完全恢复。调整后续路线为先改善VAE连接解码和图转面约束，再评估DiT LoRA，Qwen后置；未启动训练。
  - `ai-mesh/outputs/meshvae-official-diagnostic-20261128/`保存OBJ/GLB、latent/解码向量、五视图、诊断及102项校验通过的结果；本机补充表面距离，肩甲均值平均约0.214%源对角线，不作为拓扑或动画验收。9份测试Python脚本语法检查及文档diff检查通过，更新goal/design/spec/task/todo。
  - 结果与ZIP已备份 `MyDrive/ai-mesh/runs/meshvae-official-diagnostic-20261128/`及同级目录，校验、刷新卸载完成；本次GPU已释放，管理面板确认 `No active sessions`。补充表面误差仅保存在本机，不改已校验压缩包。

- ✅ [2026-11-28] 完成 MeshFlow LoRA 与接入 Qwen 的训练路线比较。
  - 依据肩甲实测、官方源码和模型卡，建议先诊断干净网格的 VAE 重建，再优先尝试几何 DiT LoRA；Qwen后续承担语义/指令条件，需要纯3D桥接监督。记录数据、缺失预算条件、适配位置及16GiB训练峰值待验证的边界。
  - 更新design/spec/todo；只记录建议，不修改模型/训练器、不启动训练，不将推理显存当作训练显存，也不将非流形候选作为合格训练真值。

- ✅ [2026-11-28] 只读复核并解释官方 MeshFlow 肩甲候选的连接缺陷。
  - 直接读取候选 OBJ：35条边共用3个面、2条共用4个面，涉及78面；825条双面边中10条存在同向绕序，另1条边界边。明确不是37个孔洞，统一法线不能独自修复多面共边；更新design/spec/task/todo，未修改网格或运行训练。

- ✅ [2026-11-28] 完成完整官方 MeshFlow 肩甲低模候选测试，保留真实拓扑缺陷。
  - Colab T4，纯几何、4096 槽位/28 步/seed42/CFG2.5/FP16，官方源码未改；权重 SHA 再核验，mmap 降低加载内存。2302V/4600F → 287V/588F，减少 87.22%，采样与解码 30.63秒，峰值 allocated 4.887GiB。
  - 输出 OBJ/GLB、latent、条件点、同尺度五视图和报告。主形基本保留，但 37 条非流形边、1 条边界边及绕序问题，仍为候选；没有训练、补洞或后续简化。独立位置索引复核原件，顶点单连通，避免把 22 个流形边面邻接岛误称散件。
  - `ai-mesh/outputs/meshflow-official-shoulder-20261128/` 保存测试脚本、13项校验通过的推理结果及采样表面误差；结果已备份 `MyDrive/ai-mesh/runs/meshflow-official-shoulder-20261128/`，Drive校验、刷新卸载和 GPU 释放完成（No active sessions）。8份测试脚本语法解析通过，原件 SHA 与官方源码保持不变。更新goal/design/spec/task/todo，后续预算与质量修复保留待办，自研v2继续停止。

- ✅ [2026-11-28] 核验Vivaldi下载的官方MeshFlow发布包及减面控制边界。
  - `/mnt/model.pth` 4,508,470,663字节，SHA256与已登录HF的官方LFS一致；`config.yaml`1485字节。weights_only/mmap只读加载成功，VAE231.46M、DiT895.61M、全部FP32；未运行推理。
  - 实际配置缺省关闭数量条件，权重无对应投影键，官方加载器会忽略`--num_verts`。明确VAE自重建与DiT三角低模候选生成区别，严格面预算/保型/动画/贴图未验收；更新goal/design/spec/task/todo，移除等待下载状态，自研保持停止。

- ✅ [2026-11-28] 按用户最新要求停止自研MeshVAE v2，转为等待官方权重下载。
  - 此前确认后已新增 `meshvae_paper.py`、`meshvae_paper_data.py` 和两份paper配置；尚未测试，训练/存储/Colab入口未完成，不能作为可用功能。没有启动训练。同步goal/design/spec/task/todo中的未完成状态，保留文件供后续决定。

- ✅ [2026-11-28] 完成MeshVAE论文复现核查与150件数据表示审计。
  - 读取论文正文/附录及公开实现，定位简化版在邻居编码、channel split、连接目标、padding和规模上的差异；登记式(2)/式(4)符号、mask阈值、可选PE等约定，新增专项design/spec/task及索引。
  - 公开结构meta计数233,815,975参数、FP32891.94MiB；这是选定结构计数，非受限权重核验。原150件真值边oracle：140件面集合一致，10件多32面、无漏面，最大度21；146件存在同坐标多索引。保存dataset-oracle报告，未改源模型。
  - 用户改回自研，官方申请未提交并停止；清理对应待办，goal转向论文v2。模型代码/Colab训练尚未执行，等待已告知文件方案的确认。解释官方4.51GB发布包与VAE/DiT的区别，不将参数估算宣称逐张量验证。

- ✅ [2026-11-28] 检查已登录账号的官方 MeshFlow 访问申请表。
  - 确认必填身份/机构/职业与条款字段，集中询问缺失真实资料；尚未填表、接受条款或提交。更新训练task、design/spec/todo，仅记录申请状态，不保存个人资料。

- ✅ [2026-11-28] 核查用户提供的MeshFlow文章与官方权重，准备Colab扩大训练方案。
  - meta计数自研46.84M/133.42M配置，拟新增独立配置和笔记本；已按项目规则请求规模确认，尚未改训练代码或启动计算。
  - 官方仓库manual gated，config/model两文件均401；元数据显示发布包4,508,470,663字节，不等同单独VAE大小。更新design/spec/ref及训练task；官方模型未下载，Colab训练未计为完成。

- ✅ [2026-11-28] 完成 MeshVAE 在既有 Objaverse 数据集上的冻结测试并核实大小。
  - Drive归档337,607字节及30件源SHA与原记录一致；CPU2线程89.97秒，val/test各0/15通过，27件非流形、1件空面、1件提取超限。保留全部失败及29件候选，未重新训练。
  - 参数1,373,737、FP32权重5,505,772字节；30件latent重载一致、权重不变。保存角色/灯具/包装盒五视图及124项产物SHA，更新goal/design/spec/task/todo。用户随后要求参考新文章在Colab扩大训练，该工作另行执行，不计为已完成。

- ✅ [2026-11-28] 自研 MeshVAE 首版实现与 CPU 单资产测试完成，肩甲质量仍失败。
  - 新增 `meshvae.py`、`meshvae_run.py`、`meshvae-small.json`、`test_meshvae.py`：全网格特征、token 合并/拆分、变分latent、坐标/法线/mask/边/面监督、独立checkpoint/latent与自由提取。137万参数，不依赖官方受限权重，旧233M保留。
  - 32项测试通过（95.03秒）；四面体200步41.79秒，4点4面重建、无原件解码OBJ SHA一致，点到面采样P95/原对角线1.25%。肩甲全2302点4600面训练200步483.94秒，坐标MSE0.00548，但99509条预测边导致三边环超10万，明确提取失败；保存权重、latent、连接诊断和纯点五视图，不把点云当网格。
  - 源码ZIP 22文件/53,826字节、CRC/SHA通过。更新 goal/design/spec/task/todo/README，完成项移出todo，保留连接改进/泛化/预算任务。未安装依赖、启动GPU、训练Qwen、提交Git或修改源肩甲。

- ✅ [2026-11-28] 补充 MeshFlow MeshVAE 结构解释及当前架构差异。
  - 核查官方论文与 `meshflow_vae.py`，在 design/spec/todo 记录顶点/邻接输入、token 合并拆分、分布 latent、有效 mask 和连接特征恢复流程。明确单独 VAE 不保证预算减面、连接合法或动画布局；仅文档说明，未接入模型或训练。

- ✅ [2026-11-28] 核对并说明当前编解码方法及内部转换。
  - 依据 `mesh.py`、`model.py`、`storage.py`、`cli.py`，同步 design/spec/todo：当前为连续确定性自编码器，包含规范编号、归一化、面特征/token、latent 压缩、坐标/索引解码和尺度恢复；不包含图片/体素转换、VQ、VAE、扩散或真实 Qwen。
  - 明确 NPZ 文件压缩与神经有损编码的区别，编码包不存原网格。仅文档解释和代码核查，未修改程序或启动训练。

- ✅ [2026-11-28] 完成 Codec 重建质量诊断与优化路线研究。
  - 复算 60 件现有 OBJ 和 6 份评估：233M 每件只引用 3–4 顶点，108 面去重后仅 1–2 面；23M 为 30/252 顶点、34 个唯一面。108 非训练面数众数；定位点集目标与实际连接表面脱节，保留查询/排序/短训的待验证解释。
  - 保存 `ai-mesh/outputs/colab-delivery/codec-quality-diagnosis-20261128.json` 及 66 项输入 SHA；核查 PolyGen、MeshGPT、MeshAnything V2、MeshFlow 官方资料。新增诊断 task，更新 goal/design/spec/ref/todo。
  - 提出数量/坐标/连接分离评估、1/8/32 件过拟合、历史条件面指针解码和长期 MeshVAE 对照；方案尚未实现，未启动训练或修改产品代码，不宣称质量已修复。

- ✅ [2026-11-28] 在中型 codec 基础上再扩大约十倍并完成 T4 可行性训练。
  - 新增 `ai-mesh/examples/large.json`：768 维、12 头、12 编码块、顶点/面各 9 解码块；233,088,782 参数，是中型的 9.9675 倍。复用既有网络/训练代码，输出仍为 256 顶点/512 面，旧模型保持独立。
  - 配置/meta 计数通过，4 项深层训练测试通过（7.58 秒），6 个复现代码单元语法检查通过。真实大模型新增块全部获得有限梯度；稳定性预检仅使用训练资产，最终 lr=3e-6。
  - T4 完成 5 轮/600 步，464.88 秒；checkpoint 重载逐张量一致，权重文件 889.22 MiB，训练峰值 allocated 5.10 GiB、reserved 5.94 GiB。该结果只适用于本批小网格，不证明真实高模 16GB 可行。
  - 验证/测试基础检查均 0/15；顶点数和坐标随输入变化，但全部预测 108 面，前 3 件严重收缩，所有资产有重复面/非流形边，质量仍失败。网络、学习率和轮数均改变，不宣称十倍参数带来质量收益。
  - 完整产物保存 `MyDrive/ai-mesh/runs/codec-large-e5-20261128T095031Z/`，92 项 SHA 校验通过；轻量报告 ZIP 604,963 字节、不含权重，本地 CRC/SHA/91 项文件校验通过。Drive 刷新卸载、`No active sessions` 及关闭本次标签已确认。
  - 更新 goal/design/spec/task/todo/usage/README，完成项从 todo 移除，保留质量诊断和公平对照任务。未安装依赖、购买算力、训练 Qwen/LoRA、提交 Git 或修改主工程发布状态。

- ✅ [2026-11-28] 将纯三维 codec 扩大至 23,384,846 参数并完成 Colab 20 轮对照。
  - 修改 `config.py`/`attention.py`/`model.py`，新增 `examples/medium.json`、`geometry_loss.py`、`refine.py`、`tests/test_refine.py`；384 维、4 个新增编码块、顶点/面各 3 个解码块，mesh latent 128×384。旧配置层数默认 0，保持旧权重兼容；27 项测试通过（42.93 秒）。
  - 新增点集/范围目标、乱序训练、周期标准权重、验证选模和完整权重 warm start；保存不含优化器，明确不声称精确断点恢复。暂停实际 Qwen 接入。
  - T4 固定 120/15/15 从零训练 20 轮/2,400 步，544.15 秒，选择第 20 轮；FP32 权重文件 89.23 MiB，逐张量重载一致，峰值 allocated 823.36 MiB、reserved 962 MiB。
  - 新旧同一评估目标下，val/test 自由点集误差下降约 41%/37%；但 150 件都输出 252 顶点/108 面，前 3 件形状近乎相同，发生输出塌缩，各候选均有重复面/非流形边，val/test 基础检查均 0/15。保留失败结论，不将参数扩大或损失下降当作可用重拓扑。
  - Drive：`MyDrive/ai-mesh/runs/codec-medium-e20-20261128T092704Z/`；两份 checkpoint、源码、复现笔记本、30 件候选和完整报告已逐文件校验（94 项）。轻量报告 ZIP 728,281 字节、不含权重，本地下载/CRC/SHA 通过。Drive 刷新卸载完成，确认 `No active sessions` 并关闭本次标签。
  - 更新 goal/design/spec/task/todo/usage/README，移除已完成待办，保留输入依赖/连接/数量质量诊断及精确恢复任务；未提交 Git、安装依赖、购买算力或改主工程发布状态。详见扩大模型任务记录。

- ✅ [2026-11-28] 核对并校正面向 LLM 的训练主线。
  - 审查 `train.py`、`model.py`、`bridge.py` 和桥测试：现有训练未经过真实 Qwen，桥仅为接口；自重建预训练不能代替输入对齐、指令适配与 LLM 条件几何输出。
  - 更新 goal/design/spec/todo，记录完整纯 3D→Qwen→几何输出流程、所需监督、冻结/梯度契约及消融验收；参考 PointLLM/MeshGPT 官方资料并区分适用边界。保留当前几何失败事实，不归因于缺少 LLM，不声称接入即可解决。
  - 本轮仅方案评审和文档校正，未修改模型/训练代码、安装依赖或启动新训练。

- ✅ [2026-11-28] 完成 Colab T4 首轮真实数据底模训练及失败质量评估。
  - 调用既有 API，Objaverse 120/15/15、默认 849,934 参数 codec，20 轮/2,400 步、seed=42，覆盖五档全局 token；训练 122.774 秒，损失 7.917012→6.097749。没有修改训练核心或安装依赖。
  - 验证基线损失 8.151434→6.830527，测试损失 7.129871；自由解码基础检查 val 2/15、test 0/15。记录明显收缩、重复面、非流形边和数量错误，不将训练完成或损失下降称为重拓扑成功。
  - PyTorch 训练峰值 allocated 66.75 MiB、reserved 98 MiB，仅代表最高 256 顶点/417 面的小样本，不包含全部驱动占用或证明高模 16GiB 可行。
  - 完整权重重载逐张量一致；78 个实验文件在 Drive 校验通过，保存 30 个候选、全部失败报告、源码、复现笔记本和对比图。目录 `MyDrive/ai-mesh/runs/codec-objaverse-e20-20261128T080648Z/`；同级 ZIP 3,579,091 字节，SHA256 `1f1e717c86e42f5d9e0c322c457c2990e547d79aa27cd73da61ea2bd8f950985`。Drive 已刷新卸载。
  - 刷新后重试终止 GPU 会话，确认 `No active sessions` 并关闭本次标签；保留释放证据。新增首次训练 task，更新 goal/design/spec/todo/usage/README；完成项从 todo 移除，保留质量诊断、断点恢复、配对与语义训练。未训练 LoRA/Qwen、购买算力、提交 Git 或修改主工程发布状态。

- ✅ [2026-11-28] 完成首批 Objaverse 数据直接下载到 Google Drive 及 Colab 预检。
  - 用户完成 Drive 授权后，用现有 Colab CPU 笔记本处理 4 个元数据分片，共 20,000 条、1,261 件候选；接受 150 件，排除 178 件，本次下载 212,072,515 字节。
  - 保存到 `MyDrive/ai-mesh/datasets/objaverse-static-v1/`；训练/验证/测试为 120/15/15，归档 CRC/SHA256、逐文件 SHA256 和全部样本的原训练器读取均通过。记录粗类别覆盖与无语义监督的边界。
  - 最终审计确认 UID/规范几何指纹均为 150 个唯一值、清单与来源划分一致；337,607 字节 `dataset.zip` 的 SHA256 为 `af22b79087c44a6fd8e3148dc27f14bda8c7192aeff2e18805b6c295912c6ee5`。Drive 写入刷新/卸载成功，原始缓存和数据均持久保存。
  - 清理临时出错检查单元，保留通过的审计输出；终止本次 CPU runtime 并确认 `No active sessions`。笔记本和数据保留在 Drive，后续可重新挂载使用。
  - 更新 goal/design/spec/task/todo/usage，移除数据准备待办，仅保留 GPU 短训、留出质量与后续配对数据任务。本轮未修改产品代码、安装依赖、启动训练、购买算力或提交 Git。

- ✅ [2026-11-28] 实现 Objaverse 小批次数据入口与 Colab 直接保存 Drive 的笔记本。
  - 新增 `ai-mesh/meshcodec/glb.py`、`objaverse.py`、`tests/test_dataset.py`、`notebooks/prepare_objaverse_drive.ipynb`；固定数据 revision，按源许可和实际容量筛选，保留原 GLB、作者/来源、SHA256、拒绝报告和资产划分，粗类别不进入监督。
  - GLB 支持静态场景层级/TRS/矩阵/镜像、交错 accessor、共享顶点；不自动焊接/删面/减面，明确拒绝不支持格式。缓存有校验与下载限额；生成可从 Drive 复制至 `/content` 的数据归档。
  - 全部 23 项 CPU 测试通过（129.78 秒）；本地真实动物/角色/家具各 1 件，2 件因实际顶点数超限排除。3 件均通过训练器预检，8,709 字节归档的 CRC/9 项内容 SHA256/归档 SHA256 校验通过。
  - 已上传内嵌源码笔记本到用户 Colab 并运行 CPU 初始化；Drive 文件权限授权后挂载失败，原因未确定，Google 还列出照片/联系人等权限，已请用户自行确认。正式 150 件云端下载尚未开始，不记为已完成。同步 goal/design/spec/task/todo/usage/README；未安装依赖、启动训练、修改主工程发布状态或提交 Git。

- ✅ [2026-11-28] 核查真实数据集入口及用户 Vivaldi 9222 的 Colab 可用性。
  - 通过现有登录会话读取 Colab 余额 0 compute units；T4 可选，高级 GPU 选项禁用；选择 T4 后实际连接到 GPU backend，随后释放测试 runtime。未购买算力、挂载 Drive、执行训练或写入新的 Drive 笔记本。
  - ref 补充 Objaverse 按 UID 获取、MeshAnything V2 训练/测试归档、TailorRig RigNet 最小 3,057 面超容量及 PartNet 注册入口；同步 usage、design/spec、todo。未下载数据、修改训练代码或提交 Git；未保存账号邮箱和凭据。

- ✅ [2026-11-28] 明确当前应训练的底模及分阶段边界。
  - 对照 `model.py`/`config.py`，将顺序记录到 design/spec/todo：三维 codec 自重建、通用多预算高低模训练、领域 LoRA、已有 Qwen 的桥对齐。
  - 明确低模容量、语义标签、合成细分数据和小样本泛化的边界；现有 CLI 可从零混合训练，但尚不能从完整 checkpoint 继续全量训练。仅文档澄清，未改代码或启动训练。

- ✅ [2026-11-28] 准备 Google Colab 独立源码交付和现有 CUDA 训练操作说明。
  - 新增 `docs/usage/ai-mesh-colab.md`，包含 GPU 检查、轻量依赖、数据/配置、完整训练、LoRA、候选生成及 Drive 备份校验；更新 usage、README、goal、design/spec 和断点恢复待办。
  - 本地生成 `ai-mesh/outputs/colab-delivery/ai-mesh-colab-source-20261128.zip`，22 项、34,303 字节，包含 `COLAB.md` 和逐文件 SHA256 清单；不含训练权重、数据、凭据或主工程。
  - ZIP CRC/逐文件 SHA256、独立解压 CLI 入口、6 个 Python 示例单元语法检查通过；源码包 SHA256：`b220f09947ba8e8e8deebd69dcc610d399ba0c25c397ff2fc6874f162e469372`。
  - 核对 Colab 官方 GPU/会话/Drive 限制；未修改训练逻辑、安装依赖、登录 Colab、启动云端训练或提交 Git。当前仅结束保存，定期 checkpoint 和恢复仍未实现。

- ✅ [2026-11-28] 实现可运行的纯 3D 三角面 codec、配对训练和独立 LoRA 原型。
  - 新增 `ai-mesh/meshcodec/`、CPU 示例、测试及 README：全输入覆盖、共享边聚合、精确/latent 全局注意力、多档 query、独立 mesh latent、共享顶点连接解码、识别监督 mask、训练/编码/独立解码/单命令候选生成。
  - 新增 safetensors/编码包身份校验和新架构 LoRA 的冻结底模、独立保存与加载；LLM 双向桥可配置模型/维度并验证梯度，不冒充已训练 Qwen 能力。
  - CPU 回归 13 项通过（55.76 秒）；四面体自重建删除源后仍能解码，合成配对 12 面全部编码并输出 4 面候选。基础检查通过，未验收真实资产泛化、动画、相交、UV/贴图或 16GiB GPU。
  - 同步 goal、design/spec、索引、usage、todo 和 `task/2026-11-28_三维Codec原型实现.md`。测试临时输出改到工程忽略目录以绕过本机 `/tmp` 配额，不改现有插件、主工程发布状态或无关工作区文件；未下载模型或提交 Git。

- ✅ [2026-11-28] 将长期目标扩展为可接入 LLM 的通用三维编码/解码模块。
  - 更新 goal、design/spec、todo 与任务；定义独立几何 codec、输入/输出桥、生成/编辑后端、模式/版本契约和分阶段训练。
  - 区分感知 token 与重建 latent、工具调用与原生 mesh code 输出、带源上下文编辑与独立解码；核对 MeshGPT/MeshFlow 的表示路线。仅更新文档，未修改实现或训练。

- ✅ [2026-11-28] 明确通用物件识别范围，语义底模主候选升级为可配置的 Qwen3.5-4B。
  - 更新 goal、design/spec、ref、todo，新增范围修订任务；定义共享几何骨干、类别无关分区、领域监督、未知类回退及按域评测。
  - 核对 Qwen 官方模型卡与配置，记录模型/桥接兼容和 16GiB 分阶段训练边界；本轮仅文档，未下载模型、修改实现或实测。

- ✅ [2026-11-28] 核查公开项目训练数据，补充三角面、语义与人物动画监督来源。
  - 新增 `docs/ref.md`，记录 MeshAnything V2、MeshGPT、SQuadGen、PointLLM、Sonata/Utonia/Pointcept 与人物/部位补充数据的入口、字段、大小、用途和限制；记录四个 Hugging Face 数据仓库 revision。
  - 更新 goal、design/spec、todo 与数据调研 task；区分真实/合成配对、点云/原网格、粗绑定/精细部位标签，增加跨来源去重与缺失监督规则。
  - 仅核查网页、官方处理代码及远端元数据；SQuadGen/MeshGPT 的 Drive 归档未能核实内容。未下载训练归档、未安装依赖、未修改实现代码、未训练或提交 Git。

- ✅ [2026-11-28] 补充可配置全局 token 的设计与伪代码。
  - 更新 `goal.md`、`design/retop-triangle-token.md`、对应 spec/task/todo；定义 `globalTokenCount`、模式与权重清单校验、多档训练及全输入覆盖要求。
  - 默认 256 与候选档位均为待验证设计值；未修改实现代码、未执行训练或显存测试。

- ✅ [2026-11-28] 记录全高模三角面 Token 识别、全局注意力取舍及人物动画优先的减面方案。
  - 新增 `design/retop-triangle-token.md`、对应声明式 `spec` 和任务文档；更新 `goal.md`、索引及待办，给历史 SQuadGen 文档标记范围。
  - 明确全部输入覆盖、面几何/邻接编码、精确全局与 latent 全局的差别、Qwen 三维对齐要求、少配对数据边界及动画/预算/烘焙验收。核对 MeshGPT、Point Transformer、Sonata/Utonia、PointLLM 和 Qwen 官方资料。
  - 本轮仅文档；未修改实现代码、未安装依赖、未运行训练或显存测试，未提交/推送。文档链接、围栏和新增内容空白检查通过。

### AI 四边重拓扑设计

- ✅ [2026-11-27] 对照论文与现有代码解释SQuadGen的几何编码、布局latent生成、场解码和网格提取；同步design/spec/todo，区分重布局与减面。未改代码或运行训练。

- ✅ [2026-11-25] 补齐SQuadGen源码跨机器交付，纳入AASC的squadgen-extension。
  - 19个源码/说明文件、48,211字节Git bundle、SHA256清单和恢复README；保留3710e78精确源码提交身份。临时裸仓库恢复成功，19文件SHA全部匹配。
  - 同步新会话训练交接说明与代码位置；源码没有功能修改，权重/数据/环境不纳入。推送目标为用户AASC的origion与github，不向微软官方仓库推送。

- ✅ [2026-11-25] 整理高低模配对LoRA训练的新会话提示与数据准备要求。
  - 核对local_train/cache.py、train.py和README，明确当前仅接官方patchboard NPZ，配对条件/锚点映射及GPU适配器推理仍需补齐。
  - 提示保存goal.md，同步design/spec/todo；说明独立资产留出、单对过拟合边界、16GiB训练实测与底模/LoRA几何对照。未修改代码、未启动训练、未新增Git提交。

- ✅ [2026-11-25] 按用户要求整理SQuadGen代码与Retop AI文档的本地Git提交。
  - 独立代码仓库提交 `3710e789b9575821ec3610eb03002c787d28af4f`，包含CPU兼容、LoRA保存加载/训练及GPU原版对照工具，共19个文件；Python语法与暂存差异空白检查通过，既有训练单测及实测结果见前述记录。
  - AASC仅暂存AI目标、设计、伪代码、七份任务及相关公共文档增量；未纳入其他项目改动、CSI删除、权重、日志或测试产物。本次只做本地提交，未推送。

- ✅ [2026-11-25] 核对原版扩散模型可调参数及权重语义。
  - 依据当前infer_sqdiffuse.py/util.py/transport.py与自建adapter.py，确认无原版CFG引导强度参数；区分latent分辨率、初始噪声平滑、函数内部法线邻域权重、损失加权、四边提取和LoRA alpha/r。
  - 更新design/spec/todo；本次未修改代码、未重跑推理，独立LoRA强度仅列可选需求。

- ✅ [2026-11-25] 完成肩甲原版GPU生成、三组同场提取与五视图验收。
  - 复用run_official.py与官方权重，无模型代码修改；170NFE，采样1192.29秒，入口1322.09秒，reserved峰值13.9258GiB。源件指纹不变。
  - 默认10528四边中2面无法严格三角化；div1/s2生成9112四边，div1/s1生成2278四边，后两组当前审计均无无效面/自交。2278面版本双向P95 0.3949%/0.3410%，轮廓完整、锐边有圆化；等价4556三角面仅比原4600少0.96%，不宣称显著减面。
  - 归档artifacts/squadgen-shoulder-gpu-2026-11-25及I:/ai/SQuadGen/results/shoulder-native-2026-11-25；同步goal/design/spec/task/todo，完成肩甲验证条目移除，保留人物/预算/真实训练待办。主要14个产物远端SHA一致，6份文档格式检查通过；未训练、未修改主工程配置、未提交或推送。

- ✅ [2026-11-25] 完成SQuadGen原版全流程与参数消融，定位三孔模型压缩的关键提取配置，得到通过当前几何检查的候选。
  - 新增local_gpu/compare_official.py、run_official.py、check_quadtools_io.cpp与说明；官方模型/入口/权重不改。固定输入前向/解码与C++读取核验、鸭子真值场控制组均完成；原生解码与适配解码提取网格逐位相同。
  - 原版Windows/CUDA FPS/res8192/FP32/Dopri5/原生attention重新采样1181.55秒，reserved峰值13.93GiB；默认div0/s3仍2304面且65面无效，div1/s2/r15生成2056四边面，无自交/无无效面，双向P95 0.8609%/0.8038%。旧场相同调整得到2048面并通过；单独threshold/ringsize调整不能恢复压缩。
  - 观测hook绕过导致原NFE未知，保留原记录并单独解释；计数包装与陈旧产物保护已修正，缺失/旧/新三分支自测通过。未为计数重跑或捏造评估次数。
  - 产物归档artifacts/squadgen-official-comparison-2026-11-25，并同步I:/ai/SQuadGen/results/official-comparison；更新goal/design/spec/task/todo，移除完成诊断条目，保留跨资产/面数/真实训练待办。无主工程发布配置改动，未提交/推送Git。

- ✅ [2026-11-25] 核对适配入口与官方流程差异，完成固定预测场的无细分/平滑对照。
  - checkpoint 配置与源码配置一致；尚未完成原版端到端复现，纠正“完整参数”等同“原版效果”的表述。
  - 独立 diagnostic-no-smoothing 输出 35 顶点/33 粗面（9 个非四边面），初始提取已严重压缩，排除最终细分/平滑是唯一原因；未改模型代码、权重或原结果，未重新采样。
  - 更新 task/design/spec/todo 和 goal；根因仍需区分适配、预测场与初始提取，不能归因于缺 Qwen 或训练不足。

- ✅ [2026-11-25] 按用户指示结束本机 CPU 长任务状态，完成远端 GPU 官方完整参数推理、提取与五视图测试，候选几何失败。
  - 检查时旧进程已不存在，日志最后为第 30 次评估、t=0.24974；保留日志，将旧 running/waiting 状态修正为 stopped-process-already-exited，不推测未记录的退出原因。
  - 源码、LoRA、官方权重和示例部署到 `192.168.1.101` 的 `I:/ai/SQuadGen`，权重 SHA-256 一致；独立 Python 3.11.18 / torch 2.8.0+cu126，RTX 2080 Ti 22528MiB。
  - 新增 `local_gpu/attention.py`、`run_example.py` 与 README，`local_cpu/run_shoulder.py` 的 resource 导入兼容 Windows；保持 FP32/8192/Dopri5，完整键值查询分块。CPU/CUDA 注意力对照均通过，CUDA 最大绝对差约 1.03e-7；182 次评估、采样核心 1346.44 秒，allocated/reserved 峰值 3.54/4.11GiB；解码连续布局修复后原容差对照通过，复用 latent 恢复。
  - 新增远端任务，同步 goal/design/spec/todo，2304 个四边面、62 面严格三角化失败，双向 P95 24.658%/4.387%；五视图严重压缩/折叠，拒绝几何。归档到 I 盘，保留失败记录，todo 改为质量定位；检查图/OBJ 的候选标签去除 CPU 限定。无主工程配置/发布变更，未提交或推送。

- ✅ [2026-11-25] 核验官方完整参数 CPU 示例的运行状态，任务尚未结束。
  - 09:08 检查进程、run.log 和 final-report.json：已运行约 11 小时，09:04 完成第 29 次网络评估，t=0.24327；每次约 22 分钟，RSS 约 3.40GiB，采样进程仍活跃，无报错或网格结果。
  - 同步 design/spec/todo 的进度；保持用户选择的 8192/Dopri5 参数继续运行。仅状态核查与文档更新，未改代码、未重启任务，不把状态核查完成写成生成完成。

- ✅ [2026-11-24] 实现冻结底模的独立 LoRA 缓存、训练、保存/加载、断点恢复与 CPU 推理接入。
  - 用户要求先实现代码；先更新 spec，再新增 `/mnt/SQuadGen/local_train/` 的 adapter/runtime/cache/train/test_lora 模块和 README；`local_cpu/run_shoulder.py` 增加 adapter/base-id/checkpoint-dir 参数。未改官方训练循环、基础权重或主工程配置，未安装依赖、提交或推送。
  - 产物仅保存 LoRA 与配置/来源清单，精确续训另存 optimizer/scheduler/scaler/RNG/采样游标，绑定底模/AE/数据/实现指纹；错误权重或不兼容显式失败。实现 FP16 autocast、梯度累积和 block 检查点，CUDA 尚待验证。
  - 9 项 CPU unittest 通过：底模冻结、有效 LoRA 更新、零增量/禁用一致、保存重载与切换、错误键/形状/文件/底模拒绝、检查点梯度一致、下一步逐位续训、缓存保护及官方 NPZ→小型 AE→训练/恢复→真实推理加载入口。日志：`artifacts/squadgen-lora-tests-2026-11-24.log`；仅工程夹具，不宣称领域质量通过。
  - 官方 meta 架构匹配 56 个投影，rank 8 为 1,548,288 适配参数；FP32 纯权重约 5.91MiB。源码编译、入口 help 和差异空白检查通过。同步 goal/design/spec/task，移除已完成代码待办，保留 GPU/16GiB/真实领域几何验收和后续高低模条件扩展。
  - 最终核验：9 项 unittest 全通过（测试主体 9.874 秒，不含启动导入）；7 份文档、29 个本地链接、围栏与行尾空白检查通过。官方完整参数 CPU 示例仍在后台采样，未重启或降低参数。

- ✅ [2026-11-24] 明确“冻结底模 + 独立 LoRA 保存/加载”训练设计及不同底模的兼容边界。
  - 更新 goal 第 6.3 节、design/spec/todo，新增 `task/2026-11-24_SQuadGen_LoRA保存加载设计.md`；指定融合 qkv/proj 注入、底模/AE 指纹校验、推理包与续训包分离、条件模块完整保存、单适配器切换与往返自测。
  - 仅设计文档变更；未修改训练或推理代码、未启动训练、未安装依赖，现有官方 CPU 长任务继续运行。LoRA 实现保留待办，不标记为已实现。
  - 验证通过：6 份文档、28 个本地链接、Markdown 围栏与行尾空白；`git diff --check -- subproject/retop` 无错误。训练及加载自测尚未执行。

- ✅ [2026-11-24] 完成官方示例完整参数试验的输入核验并启动 CPU 长任务，推理仍进行中。
  - 按用户明确选择运行 README 的 res 8192 / Dopri5 / 代理 0.2%，使用官方列表首项 `3_holes.ply`；没有沿用肩甲降配。
  - 输入 9847 顶点、19702 三角面，闭合有效；预处理完成，查询代理为 710290 三角面。正在 Geometry AE 编码，尚无生成质量结论。
  - 复用既有 CPU 入口和检查器，串联成功后的五视图/报告生成及失败记录；8GiB 进程地址空间限额明确记录。无算法代码、依赖或主工程配置变更。
  - 新增官方示例任务记录，更新 goal/design/spec/todo；产物与日志位于 `artifacts/squadgen-official-3holes-2026-11-24/`。完整参数试验保留为进行中，未标为完成。

- ✅ [2026-11-24] 完成官方 SQuadGen 肩甲 CPU 推理、实际四边提取与五视图检查；候选质量未通过。
  - 经用户确认，在 `/mnt/SQuadGen/.venv` 安装独立依赖，下载并核对官方权重 SHA-256，构建 QuadExtraction / QuadQuality；新增 `local_cpu/run_shoulder.py`、`inspect_result.py`、README 和环境/补丁记录。
  - `network/utils.py` 延迟渲染依赖、可选八叉树；`util/util.py` 增加 CPU FPS。严格权重加载、官方解码数值对照、脚本语法和差异空白检查通过。
  - `artifacts/squadgen-shoulder-2026-11-24/cpu-res512/` 保存实际 OBJ/PLY、阶段日志、报告与五视图；源件未改。生成 1282 顶点、1280 四边面，采样约 789 秒；最大进程 RSS 约 3.54GiB。
  - 质量拒绝：2 个退化面、12 个严格三角化失败面，穿插未知；高→低/低→高诊断 P95 为原对角线 22.60% / 3.76%，可见大块形体缺失。res 512、Euler 16 更新、代理 0.4% 的简化测试不代表官方默认质量。
  - 同步 goal/design/spec/task，移除已执行的 CPU 测试待办，仅保留后续默认配置/表示诊断。未训练、未接入主工程、未提交或推送代码。
  - 最终核验：9 份 Markdown 的 27 个本地链接、代码围栏与行尾空白检查通过；五阶段状态均完成，OBJ/PLY/五视图/报告实际存在，质量状态明确为拒绝。

- ✅ [2026-11-24] 完成肩甲 CPU 测试的输入和源码准备。
  - 官方仓库移至用户指定的 `/mnt/SQuadGen`；原肩甲导出到 `artifacts/squadgen-shoulder-2026-11-24/`，保留原始多边形和独立 4600 三角面输入。
  - 坐标/面索引回读一致、源文件未改，单闭合组件且现有拓扑审计通过。新增 CPU 测试 task 并同步 design/spec/todo。
  - 本机检测为 2 核、约 8GB 内存、CPU-only PyTorch；尚未执行 SQuadGen 推理，未将输入准备标为生成效果测试通过。

- ✅ [2026-11-24] 完成基于 SQuadGen 的高模转低模方案与本地微调研究记录。
  - 新增 `goal.md`、`docs/design/retop-ai-squadgen.md`、`docs/spec/retop-ai-squadgen.md`、`docs/task/2026-11-24_Retop_SQuadGen_AI重拓扑设计.md`；更新 design/spec 索引和 todo。
  - 记录四边优先、可调面数、2080 Ti 22GB/16GiB 训练目标、冻结 AE 的领域适配、数据监督、高模预处理、可选贴图和 Qwen3.5 非必需结论；区分官方能力与待实现扩展。
  - 验证：核对官方论文/代码/训练与模型配置；8 份 Markdown 的 18 个本地链接、代码围栏与行尾空白检查通过，`git diff --check -- subproject/retop` 通过。未修改运行代码，未安装/下载模型，未进行训练或功能实测，不宣称 AI 工具已实现。
