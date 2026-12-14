### Qwen 接入复核

- ✅ [2026-12-07] 补充设计诊断，记录文生网格对源高模条件和面数预算的缺口，以及训练历史与完整自反馈推理的差异。将同权重三组对照记入待办。本次更新设计、伪代码及待办。

- ✅ [2026-12-07] 检查 Qwen3.5-0.8B 的本地接入、续训和 MeshVAE 自由生成验收。
  - 回读 64/128 步候选 OBJ，复核有效顶点、面、非流形边和 Chamfer。128 步解码 51 个有效顶点，目标 78，验收仍失败。
  - 模拟整批流程复现验证集候选绕序错误仍报告完成。实测 `gate` 会放过零面积三角形及单顶点相连的两个闭合壳体。小型 Qwen3.5 用同一 `--max-steps 1` 续跑时从 1 步推进到 2 步。
  - Linux CPU 上运行问答、识别、生成三个专项测试，38 项通过，1 项 CUDA 测试跳过。同步 `docs/design/meshvae-qwen-generation.md`、`docs/spec/meshvae-qwen-generation.md` 及 `docs/todo.md`。本次仅复核与更新文档。

### 通用增强版 CSI 低模

- ✅ [2026-12-06] 按用户反馈停用 QuadriFlow 后端，回归纯本地零依赖浏览器路线，升级旧版 CSI 为**通用增强版 CSI 低模**（保留“结构分区 + 大面省面 + 整洁轮廓面带”风格，补齐泛用性与稳定性）。
  - 新增 `web/contour-lab-3d/csi-partition.js`、`web/contour-lab-3d/tests/universal-csi.cjs`；修改 `web/contour-lab-3d/engine.js`（接入 `universal-repair.js` 多壳体隔离、双策略结构分区、P95 保形门禁与结构保留分块省面回退）、`web/contour-lab-3d/csi-surface.js`（增加 2.5s `structuredPlan` 超时熔断防止复杂分区假死）、`web/contour-lab-3d/low-only.html`、`web/contour-lab-3d/low-only.js`；重建 `dist/low-only.html`（892,223 字节）；同步 `docs/design/universal-csi-low.md`、`docs/spec/universal-csi-low.md`、`docs/task/2026-12-06_通用增强版CSI低模改造.md`。
  - 验证：`tests/universal-csi.cjs` 8 组跨品类模型全部通过（`shoulder.json` 完整保持 `native-area-curvature / csi-surface` P95 1.15%；均匀高密方盒与 `gap-slab.json` 均走通 `geometric-crease / csi-surface` 100% 四边、0.00% 误差；圆环、有机球体、开放薄壳、多壳体与脏拓扑均 P95 ≤ 0.80%）；`low-only.cjs`、`low-budget.cjs`、`guided-low.cjs`、`four-view.cjs` 全部通过。

### 通用纯 JS 方向场全四边重拓扑

- ✅ [2026-12-06] 修复 QuadriFlow 后端返回结果缺少 `boundary`/`guides`/`settings` 字段导致 `viewer.setData` 渲染报错的问题（[low-only.js](file:///z:/AASC/subproject/retop/web/contour-lab-3d/low-only.js) 并重建 `dist/low-only.html`）。
- ✅ [2026-12-06] 在 `192.168.1.39` 独立编译开源 QuadriFlow C++ 引擎并接入单档低模网页，实现工业级低奇点/低畸变通用全四边重拓扑，支持三引擎（QuadriFlow C++ / 纯 JS 方向场 / 旧版 CSI）同屏切换对照。
  - 独立编译 `/home/as/tools/quadriflow/build/quadriflow`（不在 Git 仓库内）；新增 `web/contour-lab-3d/server/quadriflow-server.mjs`、`web/contour-lab-3d/tests/quadriflow-server.cjs`；更新 `low-only.html`、`low-only.js`、`dist/low-only.html`（919,826 字节）及 `design`/`spec`/`task`。
  - 验证：`GET /health` 与 `tests/quadriflow-server.cjs` 5 组跨品类模型全部通过（100% 全四边、流形有效）；`shoulder.json`（4600 三角）降至 328 全四边面，奇点 16（4.8%）、畸变内角仅 0.6%、P95 1.16%、耗时 1.13s，较旧版 `legacy-csi`（畸变角 9.4%、奇点率 66.4%、P95 1.23%）显著提升；`low-only.cjs`、`low-budget.cjs` 回归通过。

- ✅ [2026-12-06] 改造 `web/contour-lab-3d/` 单档低模生成，移除硬编码资产配置，新增通用输入清洗与纯 JS 4-RoSy/4-PoSy 全四边重拓扑引擎。
  - 新增 `web/contour-lab-3d/universal-repair.js`、`web/contour-lab-3d/quad-remesh.js`、`web/contour-lab-3d/tests/quad-remesh.cjs`；修改 `web/contour-lab-3d/engine.js`、`web/contour-lab-3d/low-only.js`、`web/contour-lab-3d/low-only.html`、`web/contour-lab-3d/tests/low-budget.cjs`；同步新增 `docs/design/universal-quad-remesh.md`、`docs/spec/universal-quad-remesh.md`、`docs/task/2026-12-06_通用纯JS方向场全四边重拓扑.md`。
  - 验证：`node --check` 通过；跨品类自测 `tests/quad-remesh.cjs`（硬表面方盒、带孔圆环、有机起伏球体、开放薄壳、多壳体组合、含非流形/重面/退化面/翻转脏网格、`shoulder.json` 4600 三角→446 全四边 P95 1.59%、`gap-slab.json`）及既有回归 `low-only.cjs`、`low-budget.cjs`、`guided-low.cjs`、`four-view.cjs` 全部通过；`node web/contour-lab-3d/build.mjs` 重新打包离线单文件 `dist/low-only.html`（915,698 字节）。

# Retop 训练启动预检

- ✅ [2026-11-30] 重新检查192.168.1.101 GPU与已同步代码；核实生成入口尚缺失，本地150件Objaverse资产及120/15/15划分可用，仅有名称弱条件。
  - 新增生成design/spec/task，准备文件级确认；150件数据本地哈希/划分通过并同步到远端独立目录。没有启动训练或宣称生成模型就绪。
### 源码与文档归档提交

- ✅ [2026-11-30] 按用户推送指令整理本机 Retop 改动：独立低模/四视图工具、参考布线与拆件代码、现有测试、SQuadGen preparation-overlay 及配套设计、伪代码、任务和实验记录。
  - 保留此前合并结果与旧技能文件删除；不包含模型、构建产物、缓存及主工程报时运行结果。同步远端新增 Gami 提交后再提交本机内容，原始 stash 备份保留。
  - 修正 `squadgen-extension/manifest.json` 中补充清单的 SHA-256：旧值针对 CRLF，Git 规范化为 LF 后需按实际入库字节更新；内部源码/补丁内容与哈希不变。5 组相关自测复跑全部通过，35 份 JavaScript/Python 文件语法检查通过，暂存区外层清单及内部源码/补丁 SHA-256 全部匹配；补丁空白上下文按原格式保留。未重复运行真实模型和 GPU 验收。

### 本机 Git 更新与冲突合并

- ✅ [2026-11-30] 经用户确认合并远端更新与本地未提交改动。
  - 合并 `docs/design/retop-ai-squadgen.md`、`docs/spec/retop-ai-squadgen.md`、本日志及 `docs/todo.md`，保留远端路线说明和本机实验记录；移除已进入远端历史的待推送条目。`web/contour-lab-3d/engine.js` 保留全部远端接口及本机 `prepareWorkingSource`、`processLow` 导出，同步单档低模 design/spec 合并约束。
  - 验证：`node --check` 通过；已有 `low-only`、`low-budget`、`guided-low`、`four-view`、`texture-supersample` 5 组自测全部通过。本轮未重新执行真实模型浏览器验收，不改变历史候选质量结论。
  - 本机改动保留为未提交状态，同步前 stash 继续保留作备份；未安装依赖、未启动训练、未发布产物。

# Retop 变更日志

### Qwen无DiT生成训练入口

- ✅ [2026-11-30] 实现文字条件连续latent生成、完整4096×64缓存、FP16/LoRA及可恢复训练，并部署到192.168.1.101独立环境。
  - 新增qwen_generation.py、qwen_generation_run.py、prepare_dataset.py、run_first_training.py、qwen-generation.json与test_qwen_generation.py；扩展official_meshvae_adapter.py，固定trimesh5.2.2，同步design/spec/task/usage/goal。
  - 130件AI形状描述全部完成官方VAE编码，划分103/14/13；保留弱监督来源、原模型和既有结构修复。Qwen0.8B固定revision，VAE-only只提取官方参数，不加载DiT。
  - Windows生成专项10项通过，包括真实CUDA FP16异常梯度重试；Linux早期完整89项通过。保留两个旧Windows后处理兼容问题，未将它们隐去或改写算法。
  - 最终Linux完整回归91通过、1项无CUDA跳过（165.30秒），Windows已覆盖对应CUDA测试；语法与git diff --check通过。
  - 修复无编号cuda设备索引与零起始向量FP16反向溢出；v3单资产8步通过：loss2.08174→1.29757、有效槽位MSE1.13616→0.92049，峰值allocated4156314624/reserved4968153088字节，可恢复检查点已写入。8资产32步也通过（loss2.23921→1.17602、MSE1.24390→0.93567、AMP重试2次），13:40启动103资产20轮阶段，13:41确认首个真实优化步及稳定显存；整批完成及生成质量尚未验收。

### Objaverse逐件视觉标注

- ✅ [2026-11-30] 对150个网格逐件查看五个方向并核对来源，完成AI视觉标注及独立JSONL、CSV和HTML复核页。
  - 新增objaverse-visual-annotations设计/spec/task；完整预览150张、联系表15张，4件辅助放大图。高/中/低100/41/9，语义候选59、形状描述候选130；原150件SHA与120/15/15划分保持一致。
  - AI来源、人工确认0、顶点分割0，保留名称不符和两组顶点集合重复候选；未改训练代码、未启动训练。清除已完成推送的过期待办，之前版本已推到5ee6be2d。
  - 标注包5939766字节，SHA256=b4c2c712bea61ea9334ff79d175a5981a72775ebd064d6bceffda758a1fc9e95；同步到192.168.1.101的I:/ai/retop-qwen-20261130/ai-mesh/outputs/annotation-review-20261130。远端验证178个清单内文件及150个原模型绑定；包共179个文件（含manifest）。打开index.html离线复核。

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

### 参考布线约束减面

- ✅ [2026-11-27] 由助手按已选彩色布线参考配置令牌分区约束，接入单档网页。
  - 新增 guided-low.js、lingpai-guide-profile.js、tests/guided-low.cjs；修改 engine.js、low-budget.js、low-only.js/html，构建离线页。原件指纹匹配时启用，其他模型沿用原流程。
  - 2026-11-27 原OBJ与PNG网页端到端通过：500等价三角、344顶点、399多边形（101四边）、11分区、138条真实分区边、68个UV岛。颜色命中100%，2倍采样；382.311秒，原件SHA不变，浏览器无脚本错误。导出OBJ重读拓扑有效，面UV完整，MTL贴图引用存在。产物 artifacts/lingpai-guided-2026-11-27/web/。
  - 约束边位置、预算拒绝、源件只读、单档/浏览器/贴图采样/真实边线回归通过；视觉复核：保留绿色/金色及主轮廓，四边面由上一版35增加到101；仍有跨中央面的斜线、卷纹处不规则三角及侧面细长面，没有完整还原参考图的整齐环线。保留8个边界环，不能视为封闭实体；当前配置是参考分区约束，不是图像逐线重建。


### SQuadGen 本机官方示例效果

- ✅ [2026-11-26] 完成本机GTX1660官方三孔示例推理及同场提取效果对比。
  - 官方权重大小/SHA验证通过；既有分阶段入口8192/FP32/Dopri5完成146NFE，采样24.03分钟、GPU全流程25.14分钟，allocated/reserved峰值3.54/4.11GiB。补齐预处理依赖，源件/实现/权重/缓存指纹未变。
  - 默认2240四边严重压缩，原生83无效面、严格三角化14失败，拒绝；div1/s2生成2048四边、4096等价三角，三孔/轮廓保留，无原生无效面/当前检出的自交，双向抽样P95约0.706%/0.689%，等价三角减少79.21%。
  - 结果位于E:/ai/SQuadGen/results/official-3holes-gtx1660-2026-11-26，含OBJ、五视图、摘要图、交互页、审计及运行报告；HTML旋转/视角/缩放/叠加检查通过。未改实现代码、未训练、未提交推送；同步goal/design/spec/task/todo并移除已完成测试待办。


### SQuadGen 配准与标签审查

- ✅ [2026-11-25] 实现独立高低模审计、配准及四边标签候选审查工具。
  - 新增独立 `local_train/audit_pairs.py`、`prepare_pairs.py`、`test_pairs.py`，更新README；覆盖原生拓扑、顶点扇、重复面、跨split泄漏、统一尺度/刚体ICP、双向表面距离和逐组件对应，默认保留人工批准门禁。独立审查问题均经失败用例复现后修正。
  - 真实小闪配准双向P95约0.84%/0.68%高模对角线；直接和显式去重复面两分支均只得到10四边/1组件、0.92%覆盖，明确拒绝，不启动训练。去重只删除工作副本索引478，原件SHA不变；报告、五视图、HTML及日志保留在E盘results。
  - 最终独立Python3.11.15/torch2.10.0+cu126环境中29项单测全部通过，43个依赖检查通过。GTX1660微型FP16更新、重载与续训通过，两项最大误差均0、底模不变；峰值allocated18.48MiB/reserved24MiB，不代表完整训练。environment-final.json与requirements-lock.txt已归档。
  - 配对测试20项通过；官方小NPZ→小AE缓存→LoRA训练/保存/恢复既有测试通过。HTML视角/叠加/拖拽/缩放实测正常，无脚本错误；工作集峰值约1.4GiB，精确自交及完整模型训练显存仍未验收。
  - 新源码导出为 `squadgen-extension/preparation-overlay` 的4文件镜像、patch及SHA manifest，回放校验通过；原bundle与3710e78身份保留。更新goal/design/spec/task/todo，未提交推送，未改主工程运行配置。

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

### 小闪第二版分区与形体导线

- ✅ [2026-11-24] 合并7个胸前碎区并准备13条美术低模参考路径，生成62分区、121接口的第二版审查结果，未进入 TopoGun。
  - `app.js`、`partition.js`、`viewer.js` 支持独立青色导线显示和校验；新增回归先失败后通过，独立网页10项测试通过，单文件构建成功。
  - 实际浏览器完成五视图复核，保存 `v2-*.jpg`；完整 `csi-partition-v2.json` 与轻量 `csi-review-v2-proxy.json` 分别保留，轻量版明确标记代理源和外置高模信息。
  - 原高低模保持不变，参考路径100个拟合段均在本轮容差内，分区曲线仍6段超目标。方案是人工选点与数据处理试验，尚未证明最终美术效果或完成 TopoGun 交接。

### 小闪美术低模分区分析

- ✅ [2026-11-24] 重新查看原 LOW.obj 对应的线框、灰模、贴图和正侧背对照，核实既有审计 SHA256 与本轮输入一致。
  - 更新 `docs/design/moxing-csi-topogun-review.md` 与对应 spec：提出结构分区、区内形体导线及贴图细节分开约束，重点修正胸袋碎区与脸部引导不足；当前为待确认方案，无代码或模型修改。

### 小闪 CSI 审查

- ✅ [2026-11-24] 使用指定 moxing 高模运行现有网页 CSI 算法并导入实际网页，保存 69 分区、129 接口结果及五视图截图。
  - `artifacts/moxing-csi-review-2026-11-24/` 保存分区 JSON、美术低模对照数据与输入指纹。30000 面分析代理不等同原高模逐面分区；7 段后处理曲线超容差、2 处近角保留。等待用户审查后才进入 TopoGun，未修改原高低模或生产代码。

### TopoGun 操作技能

- ✅ [2026-11-24] 将已验证的 TopoGun 交接、贴合、保存、OBJ 导出及验证经验整理为个人技能 `topogun-retopology`。
  - 保存于 `C:/Users/huangdong/.codex/skills/topogun-retopology/`，含入口、UI 元数据、TopoGun 2 格式参考和 CSI 试验记录；不新增自动化程序，不修改模型。
  - 官方校验器因本机 Python 缺少 PyYAML 未能启动；改用现有 Node YAML 解析器检查元数据及引用文件，不安装依赖。

### CSI 角点对齐修复

- ✅ [2026-11-24] 修复后处理二次拟合丢失已确认结构角点，导致独立 CSI 曲线绕开色块转角的问题。
  - `web/csi-boundary/postprocess.js` 向共享拟合器传入固定角点；`web/contour-lab-3d/boundary-guides.js` 按顶点编号保护角点，覆盖规整、近角复核和区域投射，旧调用默认规则不变。
  - `tests/postprocess.test.cjs` 的新增断言先失败后通过；`tests/partition.test.cjs` 检查真实肩甲的固定角点与共享端点一致。独立网页共 9 项测试通过；旧角点圆滑、交汇连接和边界修复回归通过，旧整线平滑脚本因历史样本缺失未执行。
  - 平滑 1 时保留 7 个已确认角点，曲线 41→44 段、超容差 1→0；原高模指纹不变。单文件网页已构建；五视图离线对照已检查，浏览器连接失败，实际网页机位仍待复核。详情见 `docs/task/2026-11-24_CSI角点对齐修复.md`。

### TopoGun CSI 减面试验

- ✅ [2026-11-24] 使用已保存肩甲 CSI 曲线完成 TopoGun 2 W32 交接和贴合试验，保存 `artifacts/topogun-csi-trial-2026-11-24/shoulder-topogun-final.tgs` 并原生导出 OBJ。
  - 现有 CSI 构面器准备初稿，TopoGun 全量贴合后出现 98 对真穿插；外部固定边界并限制内部位移为 25%，重新导入后保存。最终 496 四边面、992 三角面，较 4600 三角面减少 78.43%。回读验证单体闭合、无非流形、退化或非相邻真穿插。
  - 五视图对照已检查，局部轮廓和厚度仍有偏差，抽样误差 P95 为对角线 4.26%，最大 11.23%。保留可编辑试验版、实际窗口截图、对照图和检查报告。

### CSI 分区边界后处理方案

- ✅ [2026-11-23] 独立网页接入原 CSI 红色解析曲线显示。`app.js` 复用 curves 模式和表面深度遮挡，保留分区色块参考、原始对照及零强度网格边；`partition.js` 保存显示声明并校验曲线控制点和采样，`index.html` 更新提示。
  - `tests/app.test.cjs` 验证正常导入后的显示网络、模式及切换；几何与网页入口共 9 项测试通过，单文件构建和语法检查通过。浏览器无法建立本地页面连接，本轮实际 WebGL 多视角画面待复核。

- ✅ [2026-11-23] 记录独立平滑分界曲线需求与实施方案，明确共享接口样条、交汇端点、强度、色块参考和 JSON 回读。代码实施待确认。

- ✅ [2026-11-23] `web/csi-boundary/postprocess.js` 复用旧 CSI 近角记录，收缩短边并在各区内局部重三角化；`partition.js` 记录同区面来源并兼容旧 JSON；`app.js` 与 `index.html` 用处理网格显示色块、黄线和合并数。
  - 肩甲默认合并 898→902、353→2222，保持目标点位置与 7 个连通分区。处理后 4591 面，原始对照 4595 面。
  - 检查 8 个替换三角面，无非相邻真穿插。8 项自动测试通过，单文件构建成功，经本地 HTTP 验证默认识别、原始对照和 JSON 导出回读。
- ✅ [2026-11-23] 排查独立分区网页的黄色线来源，并记录边界规整待确认方案：当前线沿分析网格相邻分区的面边绘制；尚未实现边界后处理。
- ✅ [2026-11-23] 将可调 CSI 拟合平滑加入待确认方案；现有内部 CSI 平顺的适用范围需核对，尚未新增网页功能。
- ✅ [2026-11-23] `web/csi-boundary/postprocess.js` 实现边界显示副本和 CSI 整线拟合，`partition.js` 保存原始与处理结果，网页提供 0～1 平滑强度和原始边界对照；共享色块和显示边使用同一网格顶点，不生成低模。
  - 肩甲默认强度移动 224 点、14 点缩小位移、1 点回退；最大位移为模型对角线 0.406%，232 个中间转角平均 19.43° → 16.59°。检查三角面面积和法向及新增非相邻真穿插；共面、共点及端点接触不在该检查范围。
  - 回归覆盖平滑强度 0/0.5/1、分区粒度、输入不变、面形约束、共享边与角点、整线拟合、空间变换和 JSON 回读；浏览器 HTTP 验证原始对照及导出回读，用户标注机位和大模型代理仍需复核。

### CSI 分区粒度方案

- ✅ [2026-11-23] 分析现有肩甲四尺度分区数量并编写粗细粒度待确认方案；尚未修改代码或完成粒度功能。
- ✅ [2026-11-23] `web/csi-boundary/` 增加 0～1 连续 CSI 分区粒度，可直接输入或拖动，默认 0.5；按原 CSI 证据分层合并或细分并重建接口，JSON 保存已应用数值。
  - 肩甲 0、0.25、0.5、0.75、1 对应 1、4、7、66、125 区；验证区域连通、面覆盖、非默认共享接口和导出回读。合成条带 1001 值单调，无证据不虚构细分；旧边界修复测试通过。
  - 浏览器验证输入 `0.123456` 和应用 `0.75`；后者包含单面小分区，结构意义待复核。

### CSI 分区网页方案

- ✅ [2026-11-23] 按用户范围编写独立分区网页待确认设计：只处理高模 CSI 分区，不生成低模；实施与验证尚未开始。
- ✅ [2026-11-23] 实现独立 CSI 分区网页：`web/csi-boundary/` 提供导入、后台识别、三维分区查看和 JSON 导出回读，`engine.js` 暴露已有工作副本准备接口；不调用低模生成。
  - 肩甲分区标签、13 接口和曲线与旧完整流程一致，得到 7 区、3 段超容差；自测覆盖源不变、禁止调用候选流程及回读校验。
  - 浏览器经本地 HTTP 验证分区显示、导出回读、取消保留结果和窄屏无横向溢出；`file://` 自动测试受浏览器策略阻止，真实大模型代理与 TopoGun 未实测。

### 肩甲 CSI 分区测试

- ✅ [2026-11-23] 以工程已有肩甲高模副本运行当前默认 CSI 分区及候选生成流程。
  - `web/contour-lab-3d/reference/shoulder.json`：4595 个源面均分到 7 区，识别 13 条接口；源数据处理前后相同。
  - `artifacts/shoulder-csi-test-2026-11-23-9c6cda4e/`：保存完整结果、统计、候选 OBJ 和正背侧顶斜视对照；OBJ 回读为 265 个多边形、468 个三角面。
  - 候选仍为 7 个独立连通块、230 条开口边、零跨区实际共享边；3 段导线超出拟合容差，未完成共边构面验收。

### 小闪 CSI 分区审查

- ✅ [2026-11-24] 生成较细第三版审查结果，62 → 73 区，160 接口，保留 13 条美术参考路径。
  - 样本脚本 refine-finer.cjs、结果 csi-review-v3-finer.json、验证 v3-validation.json；通用代码未改。
  - 恢复校验、连通性、父区包含关系、源数据与导线不变检查通过；网页正背面已检查，截图 v3-front.jpg / v3-back.jpg。8 段后处理曲线超目标，等待用户审查。

### 小闪 CSI 需求分析

- ✅ [2026-11-24] 记录用户标注的小结构分区与贴图辅助需求。检查确认OBJ解析支持sourceUV，本地存在HIGH.png/lOW.tga；MTL使用旧外部路径。设计和伪代码已记录为待确认，未修改功能代码。

### CSI 贴图辅助与小结构分区

- ✅ [2026-11-24] 加入颜色贴图辅助判断和0～1强度，支持在当前分区上细分、保留参考导线及导出颜色证据。
  - 新增 texture-evidence.js；修改 partition.js、app.js、index.html、build.mjs，补充 texture-evidence.test.cjs / app.test.cjs。
  - 小闪第四版165区371接口，头带由贴图证据补出，两侧肩带小块使用独立样本人工圈选约束（76面）；审查副本约53.2MB，完整原高模结果250374433字节。原高低模SHA256与此前一致。
  - 全部15项测试通过（113秒）；网页实际完成图片导入、1→3区细分、零强度恢复1区、第四版导入与正背面审查。单文件构建和语法检查通过。
  - 贴图映射命中99.9933%，分区连通且不跨原父区，保留13条参考路径。后处理仍8段超目标及部分孤立小区，等待美术审查，未进入TopoGun。
  - 代码审查修正原始RGBA持久化膨胀、worker回传后的入口状态及界面粒度传递；不增加依赖。

### 小闪脚部分区诊断

- ✅ [2026-11-24] 对照原美术低模并追踪第二至第四版脚部边界：339→476→523；确认旧无语义细分被保留、贴图继续添加微区。
  - 已记录局部重建靴部结构的待确认设计与伪代码；未修改功能代码或替换网页结果。

### 小闪靴部结构分区

- ✅ [2026-11-25] 重建靴口带、鞋面与完整鞋底，撤销无结构斜切和鞋底纹理碎区，并修正靴舌误归裤腿。
  - 独立产物目录 artifacts/moxing-boots-review-2026-11-25/：boots-recipe.json、rebuild-boots.cjs、csi-review-v5-boots.json、完整原高模结果及review.html；通用代码不变。
  - 全模型165→144区、371→322接口；双靴6区连通，两鞋底闭环，脚部68段曲线无超差。范围外标签、上部606段曲线、原网格和参考导线不变，validate-boots.cjs通过。
  - 最终CSI正/侧/底三视图已检查；重建102.5秒。浏览器控制服务超时，旧页未替换，独立审查页和JSON的HTTP可达性已验证。全模型仍6段超目标，待美术审查。

### Retop 版本管理

- ✅ [2026-11-25] 整理提交CSI分区网页、连续粒度、共享边后处理、贴图辅助及小闪样本修正脚本和文档。
  - 大型模型、贴图、审查JSON、截图和构建产物保持本地；样本重建脚本与人工配方单独纳入版本管理。保留无关报时结果修改和旧技能删除。
### SQuadGen 本机恢复与高低模训练准备

- ✅ [2026-11-25] 恢复独立源码并完成本机环境及真实模型预检。
  - `E:/ai/SQuadGen` 恢复扩展提交3710e78，bundle与19源码SHA通过；按历史固定提交补齐QuadTools/DualMesh。既有用户修改和删除保留，未提交/推送。
  - 复用现有MSVC/CMake编译CDFGen、QuadExtraction、QuadQuality、LoopQuad；官方鸭子CDF/NPZ回读/提取冒烟完成，报告置于外置results/preparation-2026-11-25，不代表LoRA训练或人物质量通过。
  - 核对本机GTX1660 6GB及独立环境/权重缺失。真实LOW含767四边/588三角、4非流形边，高低模尺度差约78.7551倍，仅单资产，明确训练未就绪。
  - 更新goal、design/spec、todo及本机准备task，列出配准/标签/缓存/GPU adapter文件级方案；未修改实现代码、未安装依赖、未启动训练。

### 令牌模型建模与UV实测

- ✅ [2026-11-27] 完成原Contour Lab 3D流程测试与失败诊断，未修改生产算法。
  - 输入Eff_modle_UI_LingPai.obj / Eff_UI_LingPai.png；默认500三角预算，37.72秒失败于网格不可定向，未生成新模型或新UV。原件36条非流形边、333个近退化面，清理后仍不可定向。
  - 原UV可读取，坐标无越界，1098个近零面积UV三角；已检查原件正/斜/背贴图预览。texture-transfer.cjs自测通过，源OBJ/PNG哈希不变。
  - 独立测试脚本与报告位于 artifacts/lingpai-model-uv-2026-11-27/；新增design/spec/task记录，后续拓扑修复待处理。
- ✅ [2026-11-27] 完成令牌工作副本修复与原建模/UV参数复测，明确视觉验收失败。
  - 副本移除25冲突面（面积0.0025015%）、拆分219顶点，严格拓扑检查通过。默认CSI后处理产生零长度边；关闭规整/近角合并可继续，500三角预算不足。
  - 4000预算中档导出3370多边形/4000三角、153个UV岛，OBJ回读有效；颜色采样100%命中，但UV最大拉伸209825.79，同机位对照文字和纹理严重错位。近档UV退化，五档整体未通过。
  - 独立repair/budget-4000保存部分结果、真实贴图和comparison.png；原OBJ/PNG哈希不变，未改生产算法。更新对应design/spec/task和后续todo。
- ✅ [2026-11-27] 完成独立低模简化流程的代码入口检查和文件级方案；已更新design/spec伪代码与todo，等待确认，尚未修改生产代码。

### 独立低模简化流程

- ✅ [2026-11-27] 新增只设置三角面数的低模网页与独立生成入口。
  - engine.js新增processLow；low-only.html/js提供模型/贴图导入、48～65536面数、模型/UV查看和OBJ/UV/PNG/MTL导出。UV和烘焙失败保留几何；旧五档默认不变。
  - build.mjs输出dist/low-only.html，README补使用方式。新增tests/low-only.cjs和low-only-browser.cjs；真实Worker、颜色烘焙、下载回读、失败隔离、移动布局通过，geometry/uv-layout/texture-transfer及旧五档方盒回归通过。
  - 令牌修复代理单档127.225秒，4000三角、421UV岛；1024²贴图277243命中/0未命中。图像主文字纹样恢复，边缘接缝与241次法线未命中仍需复核；原件不可定向问题未被静默修复。
- ✅ [2026-11-27] 按用户要求将独立低模默认面数改为500。
  - low-only.html、engine.js的processLow默认值和README同步，重新构建dist/low-only.html；API及源码/离线页面默认值检查通过。保持原预算不足错误提示。
- ✅ [2026-11-27] 使用令牌同一修复分析代理复测独立低模默认500面。
  - processLow省略预算参数，92.624秒后报告当前候选2832三角超过500；未生成500面成品、UV或烘焙。输入指纹不变，默认500保持不变。报告repair/low-only-500-report.json。
- ✅ [2026-11-27] 定位500面预算失败原因并记录允许细节合并的新要求。
  - 当前QEM锁定2262边界点；保留这些点时三角数下界2770，保留304边界环拓扑时下界1420。292个环尺寸小于对角线1%。已保存low-budget-diagnosis.json与文件级修复方案，尚未修改算法。

### 独立低模500面算法修复

- ✅ [2026-11-27] 实现预算驱动细节归并，令牌修复副本默认500面实测通过。
  - 新增low-budget.js，engine.js明确预算错误回退；low-only.js/html加载新模块，build.mjs既有内联构建覆盖新增依赖，README同步。仅独立低模入口启用，旧五档不变。
  - 微小片/孔归并、边界累计误差约束、保守预减面及QEM均受审计；不沿用旧超预算偏移候选。令牌143.754秒生成344点/500三角/37UV岛，保留8边界环。
  - 真实Worker及low-budget/low-only/geometry/uv-layout/texture-transfer与旧五档回归通过。OBJ回读和源件哈希通过；1024²贴图322777命中/0未命中，100次法线未命中仍待美术复核。打包repair/low-only-500/lingpai-500.zip及预览，文档和todo同步。
- ✅ [2026-11-27] 记录令牌视觉参考图生图尝试结果：内置接口401/IP未授权，未生成图片，网格和原效果图未改；未切换CLI/API。

- ✅ [2026-11-27] 按用户要求重试令牌参考图生成；仍为401/IP未授权，无新图片或模型变更。

### 原高模四视角网页

- ✅ [2026-11-27] 新增浏览器原高模四视图工具，并用原令牌OBJ/PNG完成实测。
  - 新增four-view.html/js、four-view-renderer.js；复用原解析器，Worker打包单份GPU缓冲，输出正面/右侧/背面/前右斜上45度，统一正交比例。单图1024²、拼图2048×2144，支持预览和下载；build.mjs输出离线单文件，README同步。
  - 新增four-view.cjs/four-view-browser.cjs；相机、原UV方向、真实Worker、下载、取消重试、错误清理和移动布局通过；低模网页回归通过。
  - 原件913500点，1825675有效三角（既有解析器跳过32重复索引面），7.197秒输出；原OBJ/PNG哈希不变，无减面，无Blender。产物artifacts/lingpai-four-view-2026-11-27/及lingpai-four-views.zip，已逐图检查。

- ✅ [2026-11-27] 使用原高模四视图及场景特效简化提示词重试内置生图，仍401/IP未授权，未生成新图。

- ✅ [2026-11-27] 完成豆包浏览器连接诊断：9222未监听、CUA窗口绑定失败，尚未提交生图请求，未重启用户浏览器。

- ✅ [2026-11-27] 9222连接恢复后完成豆包网页生图测试。
  - 原高模四视图作为参考，场景特效小占比、不固定面数；已保存并查看artifacts/lingpai-doubao-concept-2026-11-27/concept-four-views.png（1440×1504）。保留四视角和主配色，顶部形状有所改变、局部细节仍偏多，待美术复核；不代表实际网格减面完成。同步design/spec/todo，无代码修改。

- ✅ [2026-11-27] 按用户灰模线框示例完成豆包令牌布线四视图生成。
  - 上传示例并限定仅参考线框显示，保持场景特效小占比、不固定面数；保存artifacts/lingpai-doubao-concept-2026-11-27/wireframe-four-views.png并目视检查。文字仍有立体布线、局部重复边线，仅供建模参考；同步design/spec/todo，未修改模型或代码。

- ✅ [2026-11-27] 按用户纠正保留令牌原彩色材质，仅叠加布线。
  - 豆包重新接收彩色底图，生成artifacts/lingpai-doubao-concept-2026-11-27/color-wireframe-four-views.png；已目视确认浅绿边框、深绿底板、金色文字及四视图布局。同步design/spec/todo，无代码或模型修改。

- ✅ [2026-11-27] 继续降低令牌彩色布线参考的视觉复杂度。
  - 豆包生成color-wireframe-lower-four-views.png，已目视确认平面、文字及侧面边线减少、卷纹分段更粗，主配色保留。提示词保存lower-wireframe-request.json；实际网格面数未测量，仍为建模参考。同步design/spec/todo，无代码或模型修改。

- ✅ [2026-11-27] 完成红线标注引导的游戏超低模生图试验，结果未达标。
  - 上传标注并两次生成game-ultralow-four-views.png、game-ultralow-flat-four-views.png；卷纹几何、侧面阶梯及背面图案问题仍在。保存请求及纠正提示词，更新design/spec/todo；未修改实际模型。

- ✅ [2026-11-27] 按用户要求精简提示词，让豆包自行判断游戏低模设计。
  - 保存game-free-request.json与game-free-four-views.png；已查看结果，保留绿色/金色但改变了轮廓装饰，未验证实际面数。同步design/spec/todo，无代码修改。

- ✅ [2026-11-27] 完成选定彩色布线方案的网页实现预检查。
  - 已确认low-only.js现有减面、UV、颜色烘焙、真实线框及OBJ/MTL/PNG导出能力，four-view-renderer.js可复用四视图相机；记录待确认实施方案，无代码修改。

### 单档低模彩色布线

- ✅ [2026-11-27] 完成独立低模网页的原件修复、贴图抗锯齿及真实线框四视图导出。
  - engine.js/low-source-repair.js接入受限工作副本修复，low-budget.js合并近共面凸三角；原件与旧五档入口不变。texture-transfer.js增加可选2×覆盖采样，单档使用1024²与8像素扩边。
  - low-only.html/js增加视角、默认彩色线框、模型ZIP、四视图；four-view-renderer.js绘制去重多边形边并保留深度遮挡。Worker分阶段读取原件属性以降低内存占用；build输出离线单文件。
  - 原令牌182万三角实测成功，输出500三角/344顶点/35四边面/37 UV岛，颜色命中100%，源件哈希不变；实际导出重载有效。单元及真实浏览器回归通过。产物lingpai-low-color-web-2026-11-27，视觉仍有棱角和局部细长面，法线100次回退、8个开边界，待美术复核。

### Blender令牌减面实测

- ✅ [2026-11-27] 完成独立Blender直接减面与清理烘焙对比测试（候选验收失败）。
  - 2026-11-27 Blender4.3.2实测：直接Collapse目标500但实际1413三角，原UV严重失真，耗时141.73秒（含多视图）；清理副本24个组件中的小片、0.001焊接后再减面并Smart UV/Emit烘焙，实际947三角、623点、803边界边、99非流形边，42.63秒。文字恢复但右侧和底部明显拉伸，因此拒绝作为成品，不替换网页结果。正侧顶背斜视已渲染；原OBJ/PNG SHA保持不变。产物 artifacts/lingpai-blender-2026-11-27/，comparison.png为原件/直接减面/清理烘焙的正面和斜视对比。
  - 未修改生产算法、原高模或Unity工程；未安装插件、未提交推送。

### ZRemesher Pro令牌测试

- ✅ [2026-11-27] 完成已安装插件真实原高模重拓扑、UV和贴图测试。
  - 2026-11-27 已通过正常授权调用ZRemesher Pro的QUADREMESH后端。最终目标250四边，实际691四边+23三角=1405等价三角，721顶点；49边界边、0非流形内部边。104.08秒含新UV、原色烘焙与多视图。首次运行673四边+36三角，但插件替换输入对象导致烘焙交接失败；改用独立副本后完成，结果存在运行间差异。导出重读面数及UV引用通过，原OBJ/PNG SHA不变。截图401来自更新检查，与本轮授权/计算无关。
  - 视觉：边框和卷纹布线较Decimate连续，但顶部破口/局部黑色伪影明显，49开口边且超预算，不作成品替换。真实边线以mesh.edges构建，去除Wireframe材质虚假的四边面对角线。结果 artifacts/lingpai-zremesher-2026-11-27/comparison.png、zremesh-review.zip、review-actual-edges.blend。未修改插件或网页算法，未安装依赖、提交或推送。

### TopoGun令牌试验

- ✅ [2026-11-27] 完成TopoGun原生松弛、贴合、TGS保存和OBJ导出测试，候选仍不合格。
  - 2026-11-27 完成TopoGun2.00 W32原生试验。使用ZRemesh初稿（外部转换轴向/TGS），721点、691四边+23三角=1405等价三角。原生全选顶点、Relax强度0.15自动Conform、另存lingpai-relaxed.tgs及Alias OBJ均完成。回读面数不变、49开口边、0非流形边，721点均移动，最大位移0.048453、P95位移0.003842。相同1435个顶点/面中心到原高模单向BVH抽样：P95误差0.009480→0.009039、最大0.075377→0.075501；不是双向Hausdorff或完整自交检查。源OBJ SHA不变。
  - 视觉仅局部调整，顶部破口仍在；未补洞、未减面、未完成独立手工重拓扑。没有证据说明整体优于ZRemesh。原生截图topogun-preview.png；离线同机位正背侧顶斜视及原色重烘焙由Blender执行，不能称TopoGun烘焙。产物artifacts/lingpai-topogun-2026-11-27/，原生TGS引用同目录绝对路径reference.obj（ZIP未含大型参考，跨机需重新指定）。未提交推送。

### 网页参考拆件低模

- ✅ [2026-11-27] 令牌参考路径构面及顶部圆弧修正。
  - reference-assembly.js、lingpai-guide-profile.js、engine.js、low-only.js/html、texture-transfer.js：9个独立封闭部件，金字仅贴图，装饰件独立玉石色；冠饰改圆弧截面，卷纹补曲线采样。
  - 4项专项测试通过；rounded-web原件浏览器实测88.406秒，无控制台错误，源文件哈希不变。988四边面+80三角面=2056三角等效，1046顶点，59 UV岛。
  - 已检查真实四视图；顶部轮廓较前版圆润，仍有横向面带偏密、卷纹接头及底板残留旧装饰阴影问题，未宣称美术最终通过。

### 令牌手工减面调研

- ✅ [2026-11-27] 查阅 Polycount 美术讨论、TopoGun 官方重拓扑流程和 Marmoset 烘焙指南，记录实体优先、轮廓保留、细节烘焙方案至 reference-assembly-low 设计/伪代码；本轮未修改模型或算法，中间缺口仍待修复。

### 美术高低模示例复核

- ✅ [2026-11-27] 只读检查D:/down/小闪/moxing原件：高模1499606原始三角，低模767四边+588三角=2122三角等效；确认LOW哈希匹配历史分析，复核线框/灰模/贴图与UV切缝图。已更新reference-assembly-low设计和伪代码；未修改原模型或算法。

### 连续轮廓场景低模

- ✅ [2026-11-27] 修正独立卷纹产生中央透空的构面方案。
  - 连续轮廓版已实现：原高模XY投影外轮廓76点，单个薄实体、窄边缘倒角、端盖内部翻边改善三角形；内部卷纹与金字由原色贴图表现。604三角等效、304顶点、8 UV岛。原件浏览器final-web实测32.075秒，errors为空、源文件哈希未变；中央及卷纹射线覆盖检查、单连通体/Euler=2/零边界检查通过。外轮廓保留，近距离浮雕起伏简化，不作为原参考布线的精确还原。
  - 修改reference-assembly.js、lingpai-guide-profile.js、low-only.js/html及对应测试，重建dist/low-only.html。首次浏览器运行导航超时，最终独立运行通过。

### 小闪美术低模复刻

- ✅ [2026-11-27] 完成原件/历史候选复核并新增moxing-artist-rebuild设计、伪代码与任务文档，确认旧版脸部方硬、贴图边缘及衣领黑缝；尚未实施本轮重建。

### 小闪美术效果低模复刻

- ✅ [2026-11-27] 完成原件重建候选及面部/躯干定向投影。
  - 从原高模独立生成3200三角候选（1598顶点、1359四边面），20 UV岛、2048颜色图，颜色覆盖100%，104个角法线回退；原OBJ哈希未变。LOW及lOW.tga只在独立对照程序读取。正侧背斜视已复核，脸部比2122基线更接近参考，胸袋扣带错色条块通过正面局部复投影改善；头发外缘、眼部与胡须手绘层次仍有差异。
  - 修改texture-transfer.js、app.js、README、dist；新增moxing-artist-rebuild/compare/package与portrait-projection测试。人物模板、投影兼容、抗锯齿、真实浏览器法线导出回归通过。候选几何12.031秒，烘焙501.752秒，局部复投影14.984秒。未提交Git。

### Qwen训练运行状态复核

- ✅ [2026-11-30] 2026-11-30 14:34:54（Asia/Shanghai）远端状态复核：训练进程仍在运行，日志更新至14:34:51；整批第3/20轮、222/2060步，最新loss1.18193。GPU利用率90%，总显存7767MiB；训练allocated峰值4158077952字节、reserved峰值7165968384字节。last指向checkpoint-000206-0005；尚无完成或失败报告。本次仅查询状态，没有重启或修改训练。

- ✅ [2026-11-30] 2026-11-30 16:46:08（Asia/Shanghai）复核：训练进程存在、日志16:46:01更新，整批第8/20轮、764/2060步（37.1%）；第7轮验证平均loss0.98868121，最新单样本loss1.04519022，last为checkpoint-000750-0021。GPU利用率98%、总显存7767MiB，无完成/失败报告；按已耗11113秒粗估剩余约5.2小时，不含后续生成评估。本次仅查询，未重启或修改训练。

- ✅ [2026-11-30] 2026-11-30 20:04:41（Asia/Shanghai）复核：训练进程存在、日志20:04:39更新，第16/20轮1582/2060步（76.8%）；第15轮验证平均loss1.14474791，高于第7轮0.98868121，后续按best验证快照评估而非直接采用末轮。last为checkpoint-001550-0045。GPU利用率84%、总显存7766MiB，无完成/失败报告；按23030.641秒/1582步估算训练剩余约1.93小时，后续生成解码另计。仅查询，未修改或重启训练。

- ✅ [2026-11-30] 2026-11-30 21:05:04（Asia/Shanghai）复核：训练进程存在、日志21:04:59更新，第18/20轮1846/2060步（89.6%）；最新完成的第17轮验证loss1.19387667，历史最优为第6轮0.98691397，best指向checkpoint-000618-0017，last指向checkpoint-001800-0052。GPU利用率96%、总显存7336MiB；pipeline仍为full/running，尚未开始条件对照、自由生成或解码，无完成/失败报告。按累计26649.938秒估算剩余训练约52分钟，后续测试另计。本次仅查询，未修改或重启训练。

- ✅ [2026-11-30] 2026-11-30 21:17:17（Asia/Shanghai）复核：训练进程存在、日志21:17:09更新，第19/20轮1917/2060步（93.1%）；第18轮验证loss1.27459540，best仍为第6轮0.98691397（checkpoint-000618-0017），last为checkpoint-001900-0055。GPU利用率96%、总显存7324MiB；full/running，无完成/失败报告，尚未进入生成解码。按累计27380.266秒粗估训练剩余约34分钟，生成评估另计；仅查询，未修改或重启训练。

### Qwen首轮训练完成与生成评估

- ✅ [2026-11-30] 2026-11-30 22:18复核：正式训练已完成20轮2060步，耗时28854.61秒（约8.02小时），日志最后更新21:41:32；当前训练进程已退出、GPU利用率0%。last=checkpoint-002060-0061，best=checkpoint-000618-0017（第6轮验证loss0.98691397）；末轮验证loss1.38082072。summary中的训练前8件均值loss2.23921210→0.51446979、有效槽位MSE1.24389568→0.34995213，不是全验证集结果。训练后条件对照和4096×64自由latent生成已完成，但官方VAE解码预测3869个有效顶点，超过1024提取容量，未进入面提取且未输出candidate.obj；原始free-generated.npz、free-candidate/decoded.npz及report.json保留，pipeline标记failed指后续解码提取阶段，不是训练失败。14件val条件/无描述/错配描述平均loss分别0.98691397/0.98758506/0.98712916，差异很小，尚无可靠文字控制证据。13件test未使用；未自动扩容上限、截断输出、重训或修改代码。

### Qwen生成顶点膨胀原因调查

- ✅ [2026-12-01] 完成生成/训练/官方VAE数据流静态核查，确认1024保护发生在解码后、未参与预测；记录teacher-forcing与自由反馈差异、解码监督及验收缺口。
  - 新增诊断task并更新design/spec/todo；保留原权重、源码与既有结构修复。远端SSH三次超时，实际权重对照待连接恢复；未宣称已确定唯一根因，未重训或提高提取上限。
  - CPU基线已完成：同一首个val长方体资产796731dfeb094157a7c89068ff10ba24，预处理后8顶点12面，真实latent直接解码仍8个有效顶点，假阳性0、假阴性0；有效槽mask均值30.27059、无效槽-44.80568，耗时268.56秒。结果位于ai-mesh/outputs/qwen-diagnosis-20261201-cpu/report.json及target.npz/decoded.npz。说明本地基线能正确区分真实与填充槽位，问题更集中于生成latent及其解码表现；因CPU重新编码与远端环境不同，不能替代同一远端缓存的严格排查。没有执行面提取，不宣称网格拓扑通过。

### WOL唤醒与同环境生成诊断

- ✅ [2026-12-01] 用户授权WOL后成功唤醒192.168.1.101（网卡30:9c:23:6d:0d:be，br0 UDP7/9广播），恢复SSH/GPU并完成同环境对照236.656秒。真实缓存长方体8→8、锯片78→78均无mask误报漏报；真实历史预测均值分别9、79，唯一误报都是第一个填充槽。长方体自由生成温度0为4096有效顶点，原温度0.5为3869；零温后续latent趋于重复。主要故障环节定位为自反馈生成无法维持有效到填充阶段转换，不能只归因于随机噪声或1024上限。实际Qwen前64步KV对照MSE1.14e-7，全4096给定生成历史cached/整序列对照MSE3.05e-5，存在小幅FP16差异，未声称完全排除数值因素。未训练、修改运行代码、改变上限或执行面提取。
  - 诊断包8332021字节，SHA256 a77d88ee726145ea2f6bc671516c309883cb514d529ae32691890bff85d8086c；本地验证15项清单，原始证据包3538708字节单独保留。更新design/spec/task/todo/goal，不提交模型、数据或实验日志。

### Qwen v2阶段条件与生成验收

- ✅ [2026-12-01] 按“不用兼容旧的”直接实现v2，增加文本顶点数量预测、阶段条件、填充起始参数与短自反馈训练，旧适配器明确拒绝加载。
  - 改动qwen_generation.py、qwen_generation_run.py、qwen-generation.json、run_first_training.py与test_qwen_generation.py，新增qwen_generation_gate.py；同步design/spec/task/usage/README/goal/todo。不截断完整latent，不覆盖VAE有效mask，保留原修复/合面。
  - 修复no_grad自反馈与AMP缓存导致的梯度检查点重算错误；Windows全回归98通过，2个既有后处理兼容失败保留记录；新增生成专项18项均通过。
  - 已核验58个部署文件并在192.168.1.101启动独立64步单模型试训，首步13秒、allocated3.89GiB；仅实际自由生成网格验收通过后允许后续阶段，尚未宣称形状或语义改善。未提交/推送、未改原权重与原高模。

本机Linux完整回归：99通过、1项CUDA测试因无GPU跳过（133.53秒）；Windows同一CUDA项已通过。最新训练已到single第8/64步，loss2.59955、有效槽位MSE0.98776、训练资产数量误差0；峰值allocated3.93GiB/reserved4.66GiB，last=checkpoint-000008-0008。独立val数量误差仍为70，不能将单资产过拟合当泛化。后台继续运行，尚未进入自由生成门槛。

### Qwen v2试训耗时与停止原因核实

- ✅ [2026-12-01] 核实单资产64步训练已完成，用时13.48分钟；后续网格验收因官方Mesh无export接口报错并自动停止，8资产及整批未启动。
  - 更新design/spec/task/todo/goal；仅查询并记录，未修改运行代码、未重启训练，不将接口错误解释为几何质量判定。

### Qwen官方Mesh导出接口修复

- ✅ [2026-12-01] 修复qwen_generation_gate.py、qwen_generation_run.py把官方Mesh当成Trimesh导致export异常及后续统计接口错误，统一调用官方to_trimesh()，不改变几何/权重/阈值。
  - test_qwen_generation.py新增两个完整入口契约测试；Windows专项20通过，源码与真实验收产物6个SHA核对一致。
  - 复用原生成latent成功导出锯片候选：78顶点621面、数量与mask正确，但Chamfer0.3903、344非流形边、51绕序冲突未通过验收；后续训练继续停止。结果与原失败日志分别保留，无重新训练，无提交/推送。

导出修复最终验证：Linux生成专项19通过、1 CUDA跳过（143.60秒），服务器相同专项20通过；3个Python文件语法检查与git diff --check通过。GPU真实验收正常完成但几何评分不通过，后续训练保持停止。

### Qwen单资产继续训练

- ✅ [2026-12-01] 按用户要求启动同一锯片64→128步续训，追加64步，沿用已有CLI和原优化器/配置/数据身份。
  - PID16948，独立续训日志与验收目录qwen-single-resume-128-20261201；保存64步元数据，完成后自动生成并验收同一资产，不启动多资产训练。当前只记录启动，128步质量待验收。

启动核验：已实际完成第65步（恢复后首步11.64秒），loss0.52346、有效槽MSE0.29233、数量误差0；GPU利用率62%、进程显存约5198MiB。不是仅创建后台进程，确认已继续优化；128步生成结果仍待完成。

### Qwen单资产128步结果核实

- ✅ [2026-12-01] 单资产追加64步已完成，耗时802秒，随后自动生成验收完成且未通过。
  - 数量头78、解码51/目标78，Chamfer0.34779，335非流形边、3绕序冲突；loss下降不代表自主生成合格。训练停止，GPU0%，无后续多模型训练。保存128步报告/候选并更新design/spec/task/todo/goal；未改代码或重启训练。
