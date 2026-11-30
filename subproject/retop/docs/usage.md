# Retop 使用说明

MeshFlow候选的CPU三角面合四边面、边界保护与五视图见[后处理使用说明](usage/meshflow-quad-postprocess.md)。保留混合面，不减少三角等价数。

## 纯 3D codec 工程原型

整模型类别与原OBJ每顶点部位识别的标签格式、联合训练和评估命令见[识别使用说明](usage/meshvae-qwen-recognition.md)；目前已实现代码，真实标注训练待启动。

官方MeshVAE接入Qwen的缓存、输入桥/LoRA训练与文字问答入口见 [第一阶段使用说明](usage/meshvae-qwen.md)；目前没有完成语义对齐的预训练增量。

官方 MeshVAE 的本地 CPU 角色测试见 [实验源码与重跑步骤](../ai-mesh/experiments/meshflow-public-characters/README.md)，解码后的结构修复见 [修复使用说明](usage/meshflow-structured-repair.md)。权重和第三方角色数据需按来源单独准备。

在云端训练见 [Google Colab 使用步骤](usage/ai-mesh-colab.md)：上传独立源码、检查 GPU、挂载 Drive、运行既有 CUDA CLI、保存完整底模或 LoRA。当前仅训练结束保存，尚无断点续训。

独立 Python 入口、依赖、训练清单、自重建、配对训练、可调面预算和 LoRA 命令见 [ai-mesh 使用说明](../ai-mesh/README.md)。从 `subproject/retop/ai-mesh/` 运行 `python3 -m meshcodec --help`；`python3 -m pytest -q` 运行 CPU 回归。

输入三角 OBJ 或数值 NPZ，编码全部面及孤立顶点；可只用编码包独立解码。默认输出容量 256 顶点/512 三角面，可训练其他容量。当前仅有合成小样本测试，没有通用预训练权重；Qwen 接口不等于已完成语义对齐。Blender 插件不增加依赖，UV、纹理和动画仍沿现有工具流程单独验证。

### Retop 人物 UV 倍率

在 Retop 工具启用“复杂人物”，展开“UV 与颜色贴图 → 人物 UV 纹素密度”。可分别修改脸、头发、躯干正背、手臂、裤腿和靴子的倍率并点击“应用倍率”。相同表面使用两倍线性倍率时，相对所需贴图面积为四倍。当前档已烘焙且已载入高模颜色图时自动更新贴图，其他受影响档位可按需重新烘焙。
