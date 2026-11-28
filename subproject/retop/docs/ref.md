# Retop 外部资源与训练数据

2026-11-28公开角色实测：下载 [RigNet 官方仓库 quick_start 原始OBJ](https://github.com/zhan-xu/RigNet/tree/589a928b9731b2693165e80d190e343bd6d6b762/quick_start) 全部17个，固定5个角色完成官方MeshVAE重建与结构修复对照。[官方README数据集说明](https://github.com/zhan-xu/RigNet/blob/589a928b9731b2693165e80d190e343bd6d6b762/README.md#dataset)列出完整ModelsResource-RigNetv1的2703模型及骨骼/蒙皮数据。它可作为角色结构研究来源，不能直接当作高模—美术低模配对标签；代码GPL不替代各源模型授权。本轮仅测试静态几何，详见[角色实验](task/2026-11-28_公开角色MeshVAE测试.md)。

2026-11-28论文复现追加：已读 [MeshFlow论文与附录F/G/H](https://arxiv.org/html/2606.04621v1)，对照公开VAE/网格代码，记录输入、损失符号、TokenSplit、数据/算力及公开实现差异于 [专项设计](design/meshvae-paper-reproduction.md)。用户改为自研，官方申请未提交；不再收集身份资料。

2026-11-28再次核查用户提供的[知乎介绍](https://zhuanlan.zhihu.com/p/2045906293928596215)与[官方权重](https://huggingface.co/facebook/meshflow)：文章已读，技术结论对照[官方项目](https://mesh-flow.github.io/)及本地官方源码。HF API revision `9249a90e4997e105e533d6f502453fa3b344676f`，manual gated；config1485字节、model.pth4,508,470,663字节（完整发布包，不是VAE单独体积）。文件请求401，浏览器未登录，未下载或接受协议。官方独立VAE推理支持从发布包载入，但精确配置/参数量需取得配置后核验。

## 2026-11-28 追加：Codec 质量改进依据

以下资料本轮已在线核查，但未下载权重或复现训练。与候选失败证据及工程推断分开，见 [质量诊断](task/2026-11-28_三维Codec重建质量优化诊断.md)。

- [PolyGen 论文](https://arxiv.org/abs/2002.10880)及[官方代码/Colab](https://github.com/google-deepmind/deepmind-research/tree/master/polygen)：顺序顶点模型和条件面指针模型。适合参考当前共享顶点表的历史条件解码；预训练并不等于可直接加载本工程。
- [MeshGPT 论文](https://arxiv.org/abs/2311.15475)：先学习局部几何/拓扑的量化表示及重建，再训练生成 Transformer。当前研究重点是先达到有效编解码，不直接叠加 LLM。
- [MeshAnything V2](https://arxiv.org/abs/2408.02555)及[AMT 示例](https://github.com/buaacyw/MeshAnythingV2/blob/main/adjacent_mesh_tokenization.py)：相邻三角面利用共享边压缩序列；示例有量化、合并顶点及移除无效面，不能直接套作本工程全源输入预处理。
- [MeshFlow 项目](https://mesh-flow.github.io/)、[MeshVAE 源码](https://github.com/facebookresearch/meshflow/blob/main/meshflow/models/meshflow_vae.py)、[官方运行说明](https://github.com/facebookresearch/meshflow)：几何和边连接的连续 latent，token 合并/拆分，支持单独 VAE 重建；生成 DiT 可不用图片。生成器使用表面采样，不等价于全部原面独立编码；顶点数量控制是近似条件，不是严格三角面预算。
- [MeshFlow 权重](https://huggingface.co/facebook/meshflow)：页面要求访问申请并列非商业研究许可。本轮没有申请、接受条款或下载，不能标成已就绪底模；完整训练数据/训练器也未验证。

推荐短期改造基于 PolyGen 的结构思想，长期连续 Codec 对照 MeshVAE；这些是本项目结合失败证据作出的工程建议，不是论文对当前实现的直接诊断。

---

核对日期：2026-11-28。对应[纯 3D 三角面设计](design/retop-triangle-token.md)。本次只读取官方说明、处理脚本及 Hugging Face 元数据；未下载训练归档、未解压验证、未运行训练。以下“有文件”指公开目录/API 可见，不等于本机已验收可训练。体积按十进制 GB/MB 记录，解压与缓存另计。

## 先前项目的数据入口

### 2026-11-28：当前底模的获取优先级复核

- [Objaverse 1.0](https://huggingface.co/datasets/allenai/objaverse)：跨类别原始三维资产；[官方 API](https://objaverse.allenai.org/docs/objaverse-1.0/)支持按 UID 读取标注和下载子集。适合先筛选 100–300 件跨类别、小容量低模，转换为当前 OBJ/数值 NPZ 后自重建。不要下载整个多 TB 仓库；原文件常见 GLB，需要保留场景变换、共享连接及源 UID 的转换，不是直接将 GLB 路径交给现有 loader。具体对象许可由元数据给出，不能把集合许可当作所有模型统一许可。
- [MeshAnything V2 文件](https://huggingface.co/datasets/Yiwen-ntu/MeshAnythingV2/tree/main)：当前显示 train.npz 28.9GB、test.npz 574MB。[官方训练说明](https://github.com/buaacyw/MeshAnythingV2#training)明确是处理过的部分 Objaverse 数据。用于通用低模布局；当前训练器不直接接收其集合 NPZ，需转换单模型数值数组、筛选目标容量。test 只作格式核查/测试，不能混入正式训练后继续声称独立测试。
- [TailorRig](https://huggingface.co/datasets/tencent/TailorRig)：RigNet 子集 715 件，页面标约 121MB（字节口径约 127MB），是较小的角色下载入口；该子集顶点数至少 1,592、面数至少 3,057，全部超出当前默认 256 顶点/512 面的自重建容量。需另做容量/表示方案或配对目标，不能将直接大幅简化所得网格默认视作美术真值。数据含骨架和蒙皮，不是高低模配对；仓库附带[学术用途限制条款](https://huggingface.co/datasets/tencent/TailorRig/blob/main/LICENSE)。
- [PartNet](https://partnet.cs.stanford.edu/)：26,671 个模型、24 个物体类别；用于部件识别补充，官方要求先注册 ShapeNet 账号。原部件几何和点标签包要区分，不把点云直接当三角网格。

本轮只复核官方页面和下载入口，未下载数据归档、接受访问协议或进行格式转换。公开数据不是已经准备好的高模—美术低模—动画完整配对集。

| 来源与入口 | 核对结果 | 对本项目的用途和缺口 |
| --- | --- | --- |
| [MeshAnything V2 数据](https://huggingface.co/datasets/Yiwen-ntu/MeshAnythingV2/tree/main) / [官方训练说明](https://github.com/buaacyw/MeshAnythingV2#training) | 已公开部分 Objaverse 处理数据；train.npz 28.919GB、test.npz 574MB，API 无访问门槛 | 优先用于低模三角布局/生成训练。不是人物专用，也不是已核实的雕刻高模—美术低模配对 |
| [MeshGPT](https://github.com/audi/MeshGPT#pre-trained-models-and-data) / [数据和权重目录](https://drive.google.com/drive/folders/1Gzuxn6c1pguvRWrsedmCa9xKtest8aC2) | 官方链接处理后 ShapeNet 数据，展示椅子/桌子权重；本次浏览器未打开 Drive 内容 | 可作三角网格 tokenizer、静态物体布局基线；包大小、样本字段及完整内容尚未核实 |
| [SQuadGen](https://github.com/microsoft/SQuadGen) / [官方数据链接](https://drive.google.com/file/d/1GthfgyHuYqhVeci7BJg-_6uc3QDH52IQ/view) | 官方宣布训练数据发布，描述整理约 230k 四边布局；本次 Drive 内容未能打开 | 候选布局先验。230k 是官方整理规模，不能据此确认下载包包含多少完整模型或人物；需辨别原网格与 CDF patch 数据 |
| [PointLLM 数据](https://huggingface.co/datasets/RunsenXu/PointLLM/tree/main) / [使用说明](https://github.com/Sage-PhysicalAI/PointLLM#data-preparation) | 660K 对象点云，单对象 8192×6 XYZ/RGB；66 万简述、7 万复杂指令。点云分卷合计约 77.59GB；另有 V2 100 万/70 万标注文件 | 优先用于 3D—文字对齐、类别和整体结构描述；点云无三角连接，文字无面级分区真值。V2 还需另外匹配 Objaverse-XL 数据，不能仅凭文件名当作独立对象数 |
| [Sonata 训练数据说明](https://github.com/Pointcept/Pointcept/tree/main/pointcept/models/sonata) | 列出 ScanNet、ScanNet++、S3DIS、ARKitScenes、HM3D、Structured3D 等原始/处理入口 | 以场景点云预训练为主；适合复用编码器，不优先重跑全量预训练，也不能当人物面级标签 |
| [Utonia 训练数据说明](https://github.com/Pointcept/Pointcept/tree/main/pointcept/models/utonia) / [Pointcept 数据准备](https://github.com/Pointcept/Pointcept#data-preparation) | 场景及对象数据入口；对象相关包括 PartNet、ScanObjectNN。Pointcept 另提供 ModelNet40、ShapeNetPart、PartNetE 入口 | 可训练分类/分区或作教师；每个数据集单独核对 mesh 是否保留，点云包不能直接作为三角面训练输入 |
| [MeshFlow](https://github.com/facebookresearch/meshflow) | 核对的官方 README 提供推理与权重入口，未找到完整训练数据下载说明 | 本轮不列为已就绪的数据源；模型权重不是训练数据 |

### MeshAnything V2 字段与配对性质

[官方 data_process.py](https://github.com/buaacyw/MeshAnythingV2/blob/main/data_process.py) 显示处理记录包括 vertices、faces、uid、面/点数，并从转为 watertight 的表面构建带法线点云条件。由此可借鉴“形状条件 → 低模布局”，不能宣称输入是与美术低模独立制作的真实雕刻高模。实际归档尚未加载，字段以下载后核查为准；当前脚本的合并阶段还读取 metrics，而前面的点云保存路径未写该项，重跑预处理须先核对完整数据链路。

迁移到三角面编码器时，优先取得原网格或用工作副本构建合成高模，保留共享顶点和面连接。不要从 8192 点云重建出一个网格后声称它等于原高模。官方模型受其训练面数范围约束，本项目需重新设计预算分布和规模测试。

## 人物与部位数据补充

为补足前述项目的人物标注缺口，额外核对以下官方来源：

| 来源与入口 | 已公开内容 | 本项目适配 |
| --- | --- | --- |
| [HumanRig](https://huggingface.co/datasets/jellyczd/HumanRig) | 11,434 个 T-pose 角色，网格、22 关节骨架、蒙皮；也含正视图等辅助字段。humanrig.zip 39.091GB，API 无访问门槛 | 仅使用 3D 字段；可训练关节/蒙皮及粗身体结构。多数为 AI 生成形体，不自动具备美术低模质量；缺少手指/眼睑等所需精细骨架与分区真值 |
| [TailorRig](https://huggingface.co/datasets/tencent/TailorRig) | 39,073 个角色的统一 NPZ：vertices、faces(F,3)、法线、关节名称/层级、蒙皮等；四个来源子集 | 输入契约很接近三角面模型；可构建变形约束训练。不是高低模配对；与原 HumanRig 重叠，不能按两份独立数据累计或跨训练/测试重复 |
| [PartNet](https://partnet.cs.stanford.edu/) | 26,671 个模型、24 类物体、层级和实例部件标注；官方提供原部件数据与点分割任务包，入口需按其账号流程获取 | 适合静态物体“整体—部件—细部”训练。不是人体五官数据；点标签映射到原面必须验证坐标/对应关系 |
| [Pointcept 的 ModelNet40 包](https://huggingface.co/datasets/Pointcept/modelnet40_normal_resampled-compressed/tree/main) | 约 1.7GB 的重采样点云包，分类基线 | 小规模验证类别头；不含可直接使用的原始三角面连接，面编码器需另取原网格 |

TailorRig 的子集文件在官方目录及 API 中可见：

| 子集 | 官方样本数 | API 文件大小 |
| --- | --- | --- |
| rignet/npz_public.zip | 715 | 126,649,496 字节，约 127MB（约 121MiB） |
| humanrig/npz_public.zip | 11,419 | 14,101,134,210 字节 |
| articulation_xlv2/npz_public.zip | 23,452 | 15,872,199,978 字节 |
| vroid/npz_public.zip | 3,487 | 4,056,101,165 字节 |

本次未把这些数据下载到本机。最小研究试验可先选 rignet 子集；人体动画领域扩展再考虑其余子集。子集间骨架定义不同，不能直接用关节数组索引作统一人体标签。

## 实际训练建议（本项目推断）

2026-11-28 范围修订：通用资产为基础训练集合，人体绑定数据为领域补充。MeshAnything/Objaverse、物体部位数据和 PointLLM 分别覆盖几何、部件与语义；人物、动物、家具日用品、装备、车辆机械分别统计样本与监督缺口，不以人体数据规模推定通用识别能力。Qwen 主候选为[Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B)，按[官方配置](https://huggingface.co/Qwen/Qwen3.5-4B/raw/main/config.json)适配语言输入维度；几何—语言训练数据仍需配准和过滤，不因模型增大而省略。

1. **通用三角面编码与领域结构**：从跨类别的原始网格做局部几何自监督，再用角色网格的关节/蒙皮作领域辅助监督；由骨权重派生的粗区域仅作弱标签，不等价于精确皮肤、衣物和五官分区。
2. **模型类别与部位识别**：PartNet/ShapeNetPart 等帮助学习部件层次，PointLLM 帮助学习整体语义。人体脸部、指节、甲片边界另补人工标签；缺标签的样本只计算有依据的损失，不能把缺失当负例。
3. **低模布局生成/编辑**：使用 MeshAnything V2 的网格、可取得的 SQuadGen 原布局和经筛选的美术网格。构建细分/重三角化/受控位移版本作为合成高模，目标为来源低模；这只能提供合成配对，需真实高低模与动作留出测试。
4. **Qwen 接入**：使用匹配对象 ID 的网格和 PointLLM 描述训练 projector/适配器。纯几何输入下过滤颜色、材质、文字等不可观测的监督；不能让网络靠猜测回答纹理。点云与网格需重新核对归一化变换。
5. **动画验证**：利用绑定数据施加受控姿态作为训练/验证增强；不把合成动作称为数据集自带动作。固定低模拓扑比较变形。身份相同的姿态、不同细分和不同来源副本必须留在同一数据划分。

这些来源足以开始多个训练阶段，但本次没有找到同时交付“高模＋美术低模＋精细人体部位标注＋动作”的完整一体数据集。大规模预训练数据可获得，不代表 16GiB 能复现论文全量训练；首批应小规模核查字段，再训练任务头或小模型。

## 许可与可用状态

- MeshAnything V2 数据 API 的 license 字段为空、根目录没有数据卡；需要保留 Objaverse UID 并核对源资产许可，不能继承代码许可推断整个数据包授权。
- PointLLM 数据卡标为 ODC-BY；来源模型及衍生用途仍需按原资产记录许可。
- HumanRig 数据卡标为 CC-BY-NC-4.0。
- TailorRig 数据卡链接其[自定义许可](https://huggingface.co/datasets/tencent/TailorRig/blob/main/LICENSE)，包含学术用途及非商业/非生产限制；第三方来源仍有自身条款。本轮将其列为研究候选，不标成可直接用于商业产品的数据。
- MeshGPT 官方代码为非商业许可；SQuadGen 代码的 MIT 不自动等于上游资产许可。二者 Drive 归档内容与数据条款本次未核实。
- PartNet/场景数据遵循各自下载条款；本次未登录、未提交申请或接受新协议。

## 元数据版本记录

以下版本由 Hugging Face API 查询得到，大小核验只到远端元数据，不是已下载文件校验。

| 数据仓库 | revision |
| --- | --- |
| Yiwen-ntu/MeshAnythingV2 | a00aa83f4bac6ec5725a101003c40da77c70a879 |
| RunsenXu/PointLLM | 3e3b4699f81af8bc7dcb92622feff6653e237c1e |
| jellyczd/HumanRig | fbb92a960e6eee409ceb3674be2c5841e5b8373d |
| tencent/TailorRig | 96ed3da4f5b98ef886c886467a25e2652b69b6e4 |
