# 纯 3D Triangle Mesh Codec 原型

Qwen直接生成完整MeshVAE latent的新入口见[生成训练与恢复](../docs/usage/meshvae-qwen-generation.md)：文字→因果Qwen→4096×64连续latent→冻结VAE，不使用DiT。支持完整缓存、FP16/梯度检查点、独立LoRA与优化器恢复；首轮使用AI视觉描述弱监督，效果以真实训练记录为准，不等于已具备通用重拓扑能力。

官方 MeshVAE → Qwen3.5 的第一阶段入口见 [网格缓存、桥训练与文字问答](../docs/usage/meshvae-qwen.md)。使用独立可选依赖和本地语言底模，支持输入桥及可选语言 LoRA；尚无完成语义对齐的权重，不能通过此入口输出低模。

独立 Python/PyTorch 工程，不调用 SQuadGen、不需要图片编码器、不改 Blender 环境。输入标准三角 OBJ 或数值 NPZ，全部顶点/三角面参加编码；输出连续几何 latent，解码器预测共享顶点及三角索引。附带可选识别头、LLM 双向桥和独立 LoRA。

云端运行见 [Google Colab 使用步骤](../docs/usage/ai-mesh-colab.md)。原 `train` 在结束时保存；新 `meshcodec.refine` 支持周期完整权重保存及 warm start，但尚无优化器精确恢复。

官方MeshVAE已保存解码张量的独立CPU提取修复见 [结构修复用法](../docs/usage/meshflow-structured-repair.md)。只对显式封闭输入尝试结构约束，不训练或修改官方权重，不代替无自交/动画验收。

官方MeshVAE的[公开角色/本地CPU实验入口](experiments/meshflow-public-characters/README.md)已纳入Git源码范围，包含固定配置、角色来源与校验、CPU推理和评估脚本。无需取回旧outputs归档即可准备输入重跑；官方源码和权重独立获取。5个GPU角色的3个封闭样本仅1个修复通过；CPU人形可运行但仍有非法顶点邻域，完整DiT尚未CPU实测。

数据准备见 [Drive 笔记本](notebooks/prepare_objaverse_drive.ipynb)：用 Colab CPU 把 Objaverse 小子集直接下载/转换到 Drive，再将归档复制到 `/content` 做预检。独立入口 `python3 -m meshcodec.objaverse --output <新数据目录> --limit 150 --shards 4`，不需要额外安装 Objaverse、trimesh 或 Blender。默认仅接受容量内静态三角网格，提供许可/来源记录、拒绝报告和按资产划分的自重建清单；不构造虚假的高低模配对或部位标签。

**这是可训练的研究原型，不附带通用预训练模型。** 随附四面体只验证代码闭环。未经真实数据训练，不能识别人脸/关节、产生美术布线或按语言生成模型。输出始终是候选；基本合法性通过不代表动画、美术或无自交验收通过。

## 环境和自测

Python 3.11+，依赖列于 `requirements.txt`；在独立虚拟环境准备依赖，勿安装进 Blender。已验证本地 Python 3.14.7/PyTorch 2.14.0 CPU，以及 Colab Python 3.13.16/PyTorch 2.14.1+cu130/Tesla T4。首次 Objaverse 120/15/15、20 轮训练已完成，留出自由重建基础检查仅 val 2/15、test 0/15；当前权重仍是失败诊断基线，未训练 Qwen。见 [实测与保存位置](../docs/task/2026-11-28_Colab三维Codec首次训练.md)。

从本目录执行；主工程没有对应 npm scripts，因此使用 Python 模块入口：

```sh
cd /mnt/AASC/subproject/retop/ai-mesh
python3 -m pytest -q tests --basetemp outputs/pytest-temp
python3 -m meshcodec --help
```

`outputs/pytest-temp` 是 pytest 专用临时目录，重复测试会由 pytest 重建；不要放训练数据。本机曾遇到 `/tmp` 用户配额不足，因此验收使用工程输出目录。

## 先跑自重建

新增十倍档 [examples/large.json](examples/large.json)：233,088,782 参数，是中型的 9.9675 倍，FP32 张量约 889.16 MiB。配置为 768 维、12 头、12 个编码块、顶点/面各 9 个解码块、128 个重建 latent（384 KiB）；输出上限仍为 256 顶点/512 面。需要从零训练，不能将中型权重直接加载为大型。

```sh
python3 -m meshcodec.refine --config examples/large.json --dataset data/train.json --validation data/val.json --output outputs/large-e5 --epochs 5 --interval 5 --lr 0.000003 --device cuda
```

5 轮覆盖全部全局 token 档位，用于显存/训练/保存可行性检查，不代表收敛；不与旧 20 轮作等量规模对照。独立评估输出塌缩和拓扑质量，实测见 [十倍扩展任务](../docs/task/2026-11-28_三维Codec十倍参数扩展.md)。

该配置已完成 T4 5 轮/600 步，464.88 秒，FP32 权重文件 889.22 MiB，完整权重重载一致；训练峰值 allocated 5.10 GiB、reserved 5.94 GiB。val/test 基础检查均 0/15，顶点数随输入变化但面数仍全部为 108，不能作为可用重拓扑模型。完整产物：Drive `MyDrive/ai-mesh/runs/codec-large-e5-20261128T095031Z/`，checkpoint 为 `training/epoch-0005/`。

扩大配置为 [examples/medium.json](examples/medium.json)：23,384,846 参数，FP32 张量约 89.21 MiB；384 维、4 个编码块、顶点/面各 3 个解码块、128 个重建 latent。旧默认为 849,934 参数。两者输出上限均为 256 顶点/512 三角面，源输入不按此上限截断；扩大结构需重新训练，不能加载小模型权重充当大模型。

扩大模型已在 T4 上从零训练 20 轮（544.15 秒），权重文件 89.23 MiB，27 项本地测试通过。对比小模型，val/test 自由点集误差降低约 41%/37%，但基础检查仍为 0/15、0/15，不能作为可用模型。权重/源码/复现笔记本位于 Drive `MyDrive/ai-mesh/runs/codec-medium-e20-20261128T092704Z/`，选中 `training/epoch-0020/`；详见 [本轮报告](../docs/task/2026-11-28_三维Codec抗收缩再训练.md)。

在已准备且互不重叠的训练/验证清单上，从零训练并每 10 轮保存：

```sh
python3 -m meshcodec.refine --config examples/medium.json --dataset data/train.json --validation data/val.json --output outputs/medium-e20 --epochs 20 --interval 10 --lr 0.0003 --device cuda
```

新目标在原监督上增加点集覆盖和包围盒约束。`run.json` 指定按验证损失选出的 `best_checkpoint`，如 `epoch-0010/`；它可直接交给原 encode/decode CLI。继续训练时将 `--config` 换成 `--checkpoint outputs/medium-e20/epoch-0010`，输出必须用新目录。仅加载完整模型权重并创建新优化器，不恢复动量、随机流或原训练步数；不是精确续训。

```sh
python3 -m meshcodec --threads 1 train --config examples/tiny.json --dataset examples/reconstruct.json --epochs 200 --lr 0.003 --output outputs/my-codec
python3 -m meshcodec --threads 1 encode --checkpoint outputs/my-codec --input examples/tetra.obj --output outputs/my-latent.npz --global-count 8 --face-report outputs/my-parts.npz
python3 -m meshcodec --threads 1 decode --checkpoint outputs/my-codec --input outputs/my-latent.npz --output outputs/my-reconstruction.obj
```

第三步不读取原模型，只使用编码包和匹配的 checkpoint。编码包仅含 `mesh_latents`、`perception` 和 JSON 元数据（逆变换、覆盖统计、计数预测及身份），不藏原坐标/原面连接。`reconstruct` 使用网络预测输出数量，并对照原输入数量报告重建数量是否一致。

每个输出 OBJ 同时生成 `.obj.quality.json`。退出码：`0` 基本检查通过的候选，`1` 配置/输入/运行失败，`2` 已导出候选但数量或基本拓扑检查失败。输出路径已存在时拒绝覆盖。训练不覆盖底模，所有原网格只读。

## 用高模和低模配对训练

随附一个明确的合成样本：同一四面体逐面加中心点，输入 12 面、目标 4 面。不是复杂形体测试：

```sh
python3 -m meshcodec --threads 1 train --config examples/tiny.json --dataset examples/paired.json --epochs 220 --lr 0.003 --output outputs/my-retop
python3 -m meshcodec --threads 1 infer --checkpoint outputs/my-retop --input examples/tetra-subdivided.obj --mode retop_candidate --target-faces 4 --output outputs/my-low.obj
```

`infer` 是单命令从网格到候选的入口。目标三角面数可调，但超出训练分布的数量不保证质量；解码器输出指定数量后检查重复面、退化面、非流形边，不通过时报告失败，不删面伪装达标。`--target-vertices` 可另行指定顶点数；省略时使用计数头预测。

真实训练清单是 JSON，路径相对清单文件：

```json
{
  "samples": [
    {"source": "assets/high.obj", "target": "assets/artist-low.obj", "category": "equipment"},
    {"source": "assets/self-reconstruct.npz"}
  ]
}
```

无 `target` 是自重建，有 `target` 是配对训练。高低模必须已在同一坐标系配准，目标复用源归一化变换。不会自动对齐两件无关资产。支持模式写入 checkpoint：只有自重建数据不会开放 `retop_candidate`，只有配对数据不会声称学会 `reconstruct`；混合训练可开放两者。`edit` / `generate` 明确拒绝。

可选 `parts` 是按**源文件三角面顺序**的一维类别编号数组；`details` 是同长度的 `[0,1]` 重要性标签。缺失标签用 `-1`，不计算该项损失。整体 `category` 使用配置名称；类别与部位名称表可自定义，但改变名称/维度须重新训练兼容底模。没有监督的头输出 `unknown` 或 `-1`，不把随机分数当成识别结果。`--face-report` 输出源顺序的部位概率/细节分数；已见监督也不代表精确或已校准。

NPZ 必须包含数值 `vertices[V,3]` 和整数 `faces[F,3]`，禁止 pickle/object array。OBJ 只接收三角形，非三角面要求先显式导出三角版本。几何输入退化时明确失败；不偷偷丢弃输入。UV、贴图、骨架及蒙皮不在当前 codec 范围。

## 全局 token 与输出容量

| 配置 | 含义 |
| --- | --- |
| `attention_mode` | `latent_global` 或 `exact_global`，写入模型结构，不能拿同一权重任意换后端 |
| `global_counts` / `global_capacity` | 训练支持的全局档位和 query bank 容量；默认支持 64/128/256/512/1024 |
| `default_global_count` | 默认 256；推理 `--global-count` 只能选择已训练档位 |
| `mesh_latent_count` | 独立重建 latent 数，默认 32，与全局 token 数不同 |
| `block_size` | 注意力 key 分块大小，默认 1024，不是输入采样数量 |
| `exact_token_limit` | 精确全局的显式 token 上限，默认 4096，超限失败 |
| `max_vertices` / `max_faces` | 解码输出容量，默认 256/512，**不限制或截断源高模** |

`tiny.json` 采用 4/8 全局 token、4 个 mesh latent、16/24 输出容量，仅供 CPU 测试。省略 `--config` 使用上表默认值。训练逐 epoch 轮换全局档位，每件资产都会参加各档训练；epochs 小于档位数时拒绝发布。模型规格中的支持档位不等于已通过各档质量和显存验收。

全局 softmax 跨所有输入块归一化，并按面面积赋权；孤立顶点走单独点分支。精确全局模式没有 `--global-count`，提供该参数会失败。局部分支目前是共享边邻接聚合，尚未实现完整的多层局部注意力。

训练按资产加载到设备，**单件资产的全部几何/特征仍驻留设备**；分块降低 attention 分数的临时分配，反传仍保存计算图。不是常数内存、磁盘流式大模型训练。16GiB 和 2080 Ti 尚未验收。GPU 使用顶层参数 `--device cuda`，当前 FP32；不自动降档、截断、换精度或下载依赖。

## 独立 LoRA 保存与加载

先准备训练过的完整 codec 底模，再做增量训练。rank/alpha 与新架构绑定，不可使用 SQuadGen adapter：

```sh
python3 -m meshcodec --threads 1 train --base-checkpoint outputs/my-codec --lora-rank 4 --lora-alpha 4 --dataset examples/paired.json --epochs 100 --output outputs/my-adapter
python3 -m meshcodec --threads 1 infer --checkpoint outputs/my-adapter --base-checkpoint outputs/my-codec --input examples/tetra-subdivided.obj --mode retop_candidate --target-faces 4 --output outputs/my-adapted-low.obj
```

LoRA 只训练线性层的 A/B 矩阵，其他参数冻结；增量目录只含增量权重，清单保存目标层、rank、alpha 和完整底模身份。切换底模后必须重训相应 adapter，指纹不匹配会拒绝加载。`encode` / `decode` 同样支持 `--base-checkpoint`；编码包绑定完整“底模＋增量”身份。不支持叠加 adapter、恢复优化器进度或自动合并权重。

## 接 LLM 的接口

`meshcodec.bridge.BridgeConfig` 固定 `model_id`、`revision`、`tokenizer_id`、`codec_id`、实际 `llm_hidden_size` 和几何维度，不硬编码某个 Qwen 型号。`LLMBridge` 提供：

- `encode_for_llm(perception)`：输入投影、可训练模态边界、`inputs_embeds` 和 mask。
- `decode_from_llm(hidden_states, attention_mask)`：把有效隐藏状态通过查询和交叉注意力映射为 mesh latent；需要目标 latent 监督。
- `validate_binding(...)` 及 `state_dict` 附加身份：拒绝与错误底模/codec 组合。

以上是原通用双向接口。官方 MeshVAE 的实际 Qwen3.5 语言骨干接入现由 `qwen_mesh.py` / `qwen_mesh_run.py` 实现，见[第一阶段说明](../docs/usage/meshvae-qwen.md)。**尚未加载预训练 Qwen3.5-4B或完成3D—语言对齐**；目前真实Qwen小配置随机网络用于接口验证。冻结语言模型权重时不要对训练前向使用 `no_grad()`，否则输入桥拿不到梯度。输出网格latent仍须独立训练，本轮没有实现此生成分支。

## 文件与边界

末端局部合面：`python3 -S quadify_meshflow.py --input candidate.obj --output outputs/quads`。标准库CPU运行，输出保留UV/法线/材质角点的三角/四边混合OBJ及审计报告，见[使用说明](../docs/usage/meshflow-quad-postprocess.md)。无需训练，三角等价数不变；可选原高模五视图需已有matplotlib。

整模型类别与原OBJ顶点部位识别入口为`python -m meshcodec.qwen_recognition`，提供check/train/predict/evaluate。使用显式类别与部位标注，训练桥/可选Qwen LoRA及部位分类头，见[识别使用说明](../docs/usage/meshvae-qwen-recognition.md)。本轮仅实现代码，尚无真实识别权重；原问答与结构修复接口保留。

`mesh.py` 负责输入/规范化/源映射/检查；`attention.py` 实现在线注意力；`model.py` 实现编码、计数、识别和连接解码；`train.py` 负责数据和训练；`storage.py` 负责 safetensors/数值编码包和身份；`lora.py` 负责增量；`bridge.py` 负责语言接口；`cli.py` 负责命令。

顶点按坐标规范排序，面循环旋转后排序并保留绕序；这是原型监督约定，遇到重复坐标或细微形变可能不连续。没有坐标量化、VAE 正则、扩散/flow 生成器、合法边折叠策略或拓扑修复保证。本版是连续 Transformer codec 路线的工程起点。

后续真实训练需要按原资产划分 train/val/test、类别/部位标注与多预算配对；小样本过拟合只证明优化/保存/解码能工作。公开数据入口、许可和数据缺口见 [资源清单](../docs/ref.md)。
## 独立 MeshVAE 实验入口（2026-11-28）

新增自研 `meshvae.py` 与 `meshvae_run.py`，参考连续网格 VAE 的结构思想独立编写，不使用 MeshFlow 代码/权重。旧 MeshCodec 命令、233M 配置和权重不变。

输入仍是完整三角 OBJ/数值 NPZ。53 维顶点特征包含 XYZ、法线、邻接平均偏移、度数、全部入射三角面的 19 维特征及多频位置编码。token 合并/注意力→均值与方差→连续 latent→token 拆分→坐标/法线/有效 mask/连接特征。对称边分类后枚举三边环，再由面分类头筛选；无自动补洞。输出顶点容量显式限制，输入超限拒绝，不抽掉源面。

调试配置 `examples/meshvae-small.json` 为 1,373,737 参数，width=128、2 层编码/解码、latent_dim=32、merge_ratio=4、最多 4096 输入顶点。latent 长度为 ceil(V/4)，不使用旧模型固定 128 个 mesh token，也尚未接入其可调 global 分支。mask 只预测有效槽位，不提供任意目标面数控制。当前只训练自重建，不能称作已训练的高低模重拓扑器。

```bash
python -m meshcodec.meshvae_run --threads 2 train --config examples/meshvae-small.json --input examples/tetra.obj --output outputs/my-meshvae --epochs 200 --interval 200
python -m meshcodec.meshvae_run encode --checkpoint outputs/my-meshvae/epoch-0200 --input examples/tetra.obj --output outputs/my-meshvae-latent.npz
python -m meshcodec.meshvae_run decode --checkpoint outputs/my-meshvae/epoch-0200 --input outputs/my-meshvae-latent.npz --output outputs/my-meshvae-decoded.obj
```

GPU 可在子命令前加 `--device cuda`；未指定时为 CPU。`--input` 在 train 可接多个资产，全部用于训练，不自动伪造留出集。默认训练重参数采样、KL 在 50 轮内预热；encode/evaluate 使用后验均值。checkpoint 只保存模型，不保存优化器，暂无精确断点续训；每个新目录拒绝覆盖。

独立格式 `independent-meshvae-v1`：权重 safetensors、manifest 包含配置与哈希身份；latent NPZ 仅含 `z` 和元数据，没有源点/面。decode 不需原网格；元数据的输入数量只用于质量报告，不用于选择预测顶点。新旧 latent/权重不能混用。

输出 `evaluation.json` 包括实际面数、重复/非流形、闲置点、规范槽位面精确率/召回、归一化坐标 MSE 和双向面积采样表面距离。采样距离非精确 Hausdorff；自交、动画、UV/贴图未验收。资源上限触发写明确提取失败，可能没有候选 OBJ；latent 和 checkpoint 仍保留。训练集过拟合不是泛化评估。

详细记录见 [自研 MeshVAE 任务](../docs/task/2026-11-28_独立MeshVAE原型与肩甲测试.md)。

Qwen连续生成已改用v2阶段条件与文本数量头，不兼容旧生成适配器；单资产/8资产试训各64步，实际自由生成闭环通过才进入整批。见[使用说明](../docs/usage/meshvae-qwen-generation.md)。
