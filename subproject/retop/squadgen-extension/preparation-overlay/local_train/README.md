# SQuadGen 独立 LoRA 训练

## Windows 高低模准备（2026-11-25）

独立工作目录为 `E:/ai/SQuadGen`。新增 `audit_pairs.py` 和 `prepare_pairs.py` 提供只读审计、统一尺度/局部刚体 ICP、LoopQuad 标签候选、逐组件双向覆盖检查、五视图及可旋转 HTML。**这些是审查候选，不是已批准训练标签；高条件/低布局配对缓存仍未实现。**

环境安装（只操作本工程 .venv；版本取自实际验证环境，完整依赖另存 results 下的 freeze）：

```powershell
uv venv --python 3.11 .venv
uv pip install --python .venv/Scripts/python.exe torch==2.10.0 torchvision==0.25.0 --index-url https://download.pytorch.org/whl/cu126
uv pip install --python .venv/Scripts/python.exe scipy trimesh rtree matplotlib safetensors omegaconf einops timm torchdiffeq tqdm h5py opencv-python-headless
```

按上述顺序等待每条安装命令完成，避免依赖解析期间引入另一版 torch。将 `squadgen/network/config/sqdiffuse.yaml` 与 `sqvae_geomae.yaml` 校验复制至 `checkpoints/ckpts/`；现有小模型端到端测试需要这两份配置，测试自己生成临时小模型权重，无需下载预训练权重。

PyTorch 安装来源：[官方版本命令](https://pytorch.org/get-started/previous-versions/#v2-10-0)。CUDA 轮子不等于已安装 CUDA Toolkit；此依赖集用于几何准备、LoRA 工程自测，原版渲染/FPS 等可选算子和官方权重另行核对，不宣称完整原版推理环境就绪。

```powershell
.venv/Scripts/python.exe -m unittest local_train.test_pairs local_train.test_lora -v
.venv/Scripts/python.exe -m local_train.prepare_pairs --high 'D:/down/小闪/moxing/HIgh.obj' --low 'D:/down/小闪/moxing/LOW.obj' --output results/moxing-review-new --asset-id xiaoshan-moxing --loopquad QuadTools/build/Release/LoopQuad.exe --samples 5000
```

输出目录必须不存在。`report.json` 记录双源 SHA、源拓扑、变换、ICP 停止原因、真实三角表面距离、派生标签来源、原生工具参数与哈希、逐组件对应/覆盖、内存峰值、代码指纹及人工审查状态。高模显示为表面积样本，线框显示全部边，不能凭预览判断自交；精确自交仍未检查。旋转初值相差很大、近似对称或薄层时局部 ICP 可能错配，即使误差稳定也必须复核朝向和部件。

`review.html` 为自包含页面，拖动同步旋转/滚轮缩放，可切换高模叠加；`five-views.png` 提供正、背、侧、顶、斜视。`low_aligned.obj` 保留原低模面结构，只改变工作副本的坐标。`low_quad_candidate.obj` 为 LoopQuad 派生候选，绝不修改原件；`-q 0 -m 0 --subdiv=false` 是保留最多诊断候选的参数，不是质量认可。

配对清单格式：`[{"asset_id":"name","split":"train","high":"high.obj","low":"low.obj"}]`，路径相对于 JSON 文件。可运行 `.venv/Scripts/python.exe -m local_train.audit_pairs --manifest pairs.json --output audit-new.json`。相同资产或相同源内容（包括交换 high/low）禁止跨 split；单资产只用于过拟合诊断，增强不能制造独立验证集。

准备工具始终输出 `training_ready=false`、`alignment_approved=false`、`label_approved=false`。空/非法候选、丢组件、非流形、重复面、覆盖不足会被拒绝，仍保留已配准低模审查材料。拓扑检查区分边非流形与顶点扇非流形；拒绝原生交叉四边形，不用隐式焊接或三角化掩盖缺陷。

可显式增加 `--deduplicate-faces`：仅在另存的 `low_deduplicated.obj` 中删除位置索引环完全相同（包括循环移位/反向）的重复面，并记录删除索引/原始及剩余面数/清理后审计，再交给 LoopQuad。默认关闭；不焊接、不填洞、不删除独立部件，不能代替完整拓扑修复。比较该分支时必须使用新输出目录。

现有 `train.py` 要求独立 val 样本；单资产过拟合模式尚需在标签通过后扩展，不能复制同一模型到 val 来绕过要求。

冻结原 SQ-Diffuse 和 AE；只训练 `blocks.*.attn.qkv/proj` 的 LoRA。训练、推理适配器、断点恢复已提供入口。未进行人物领域训练，也未验证 2080 Ti 的 16GiB 显存预算或几何质量改善。

在 `/mnt/SQuadGen` 执行下列命令。复用已有 `.venv` 中的 torch、safetensors、omegaconf 与官方依赖，无需 Qwen 或 PEFT。CPU 请明确使用 `--device cpu --precision fp32`；缓存命令只有 `--device cpu`，不接受 precision。默认训练为 CUDA FP16 autocast，底模与 LoRA 参数仍以 FP32 存放。CUDA 路径尚待实机验证。

## 1. 准备官方监督数据与缓存

输入需要由官方 `data_tools`/CDFGen 产生的 **patchboard NPZ**，含优质四边布局监督。普通高模 OBJ/PLY 或 `local_cpu/condition.pt` 没有目标布局，不能当训练标签。首版复现原生布局监督；独立高模/低模配准条件扩展、面数条件、贴图训练尚未实现。

创建 `samples.json`，路径相对于清单目录；同一原资产的不同细分/增强版本必须留在同一 split：

```json
[
  {"asset_id": "character-a", "split": "train", "path": "data/character-a.npz"},
  {"asset_id": "character-b", "split": "val", "path": "data/character-b.npz"}
]
```

```sh
.venv/bin/python -m local_train.cache --samples samples.json --output results/lora-cache --res 1024 --device cuda
```

缓存使用官方数据读取函数、固定采样种子、首组已有 FPS 锚点和后验 mode；原文件缺少对应 FPS 级别时沿用官方随机取点回退，记录采样参数及 loader 指纹。默认 16384 表面点，不额外做噪声增强。缓存为原始未标准化 latent 与 condition_params，训练损失中只标准化一次。缓存与 AE/底模配置绑定；文件变化、错 res 或资产泄漏会失败。缓存与训练分阶段执行，训练进程不加载 AE。

## 2. 训练并保存独立 LoRA

```sh
.venv/bin/python -m local_train.train --cache results/lora-cache --output results/lora-character-v1 --res 1024 --steps 100 --save-every 25 --rank 8 --alpha 8 --accumulation 8 --device cuda --precision fp16
```

采用官方 Linear/velocity 损失、batch 1、常量学习率、AdamW、梯度裁剪和非重入 block 检查点。`--steps` 为目标总更新步数，不是 epoch；每步做 `--accumulation` 次前反向。非有限损失/梯度明确失败，保留此前完整检查点。需要关闭检查点时使用 `--no-checkpointing`。

`report.json` 保存状态、数据/底模指纹、参数数和 CUDA allocated/reserved 峰值；`metrics.jsonl` 保存每步损失/样本索引/耗时。固定留出缓存的速度损失不能代替实际四边网格质量验收；报告始终明确 `geometry_validated=false`。

每个 `step-000025/` 独立版本包含：

- `adapter_model.safetensors`：仅 FP32 LoRA A/B。
- `adapter_config.json`：完整目标层路径、形状、rank/alpha/dropout、标准 alpha/r 缩放。
- `manifest.json`：底模/AE/配置/源码指纹、训练配置、产物哈希和验证数据。
- `training_state.pt`：optimizer/scheduler/scaler、CPU/CUDA/Python 随机状态、采样顺序和游标、完整更新步数。只使用 `weights_only=True` 读取。

新版本通过同盘临时目录校验后重命名发布，已有目录拒绝覆盖。源底模只读，不复制进适配器。首版不支持新增条件模块，遇到声明立即拒绝，避免漏存权重。该包是项目格式，不声称可直接传给 PEFT 的 from_pretrained。

## 3. 恢复或开始下一阶段

```sh
.venv/bin/python -m local_train.train --cache results/lora-cache --output results/lora-character-resume --res 1024 --steps 200 --rank 8 --alpha 8 --accumulation 8 --device cuda --precision fp16 --resume results/lora-character-v1/step-000100
```

`--resume` 严格匹配数据指纹、模型、设备、精度、线程、优化器和采样配置，恢复下一步。可以调整目标总步数/保存间隔/输出目录；改变数据或学习率请使用 `--init-adapter <目录>`，明确开始新训练阶段，重置 optimizer 和游标。更换 GPU 型号或数值后端不保证逐位确定性；当前逐位续训测试限于本机 CPU。

## 4. 加载 LoRA 生成四边网格

```sh
.venv/bin/python local_cpu/run_shoulder.py --input /path/to/high.obj --output results/lora-inference --res 1024 --solver dopri5 --steps 50 --remesh-percent 0.2 --adapter results/lora-character-v1/step-000100
```

本入口为 CPU 分阶段生成，保持既有准备/编码/采样/解码/QuadExtraction 流程。`--adapter` 只影响扩散阶段，未提供时不加载适配器。推理允许改变 latent 数，实际质量需重新测量，`res` 不等于输出面数。输出 `adapter-info.json` 记录加载来源；生成结果仍须五视图和几何审计。

不同底模训练时显式设置 `--base-id`、`--base-weights`、`--ae-weights`、`--base-config`、`--ae-config`。CPU 推理用 `--base-id` 与 `--checkpoint-dir`；目录中统一为 `sqdiffuse.safetensors/.yaml`、`sqvae_geomae.safetensors/.yaml`。复制文件改名不影响内容指纹。首版仍要求 SQuadGen 架构，不能加载其他模型家族的 LoRA。

适配器必须对应同一底模/AE/配置与计算源码；版本不符明确失败。`load_adapter(model, path, identity)` 每次先验证再撤下旧包装并加载一个新适配器，绝不重复相加；切换后需重新创建训练优化器。`remove_adapter(model)` 恢复原底模；默认不做 merge，也不自动叠加多个 LoRA。

## 自测

```sh
.venv/bin/python -m unittest local_train.test_lora -v
```

测试缩小的真实 SiT、零增量一致、底模冻结、LoRA 梯度、保存重载/切换、错误权重/指纹/形状拒绝、检查点梯度等价、下一步精确续训、缓存泄漏/损坏，以及官方 NPZ 读取→小型 AE 缓存→训练入口→断点恢复。小模型和合成验证张量只验证代码，不是官方预训练质量或人物泛化实验。
