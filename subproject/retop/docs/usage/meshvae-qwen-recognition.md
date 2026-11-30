# 纯3D类别与部位识别训练

入口：`meshcodec.qwen_recognition`。输入官方MeshVAE的连续latent，使用Qwen3.5语言骨干；没有图片输入。输出整模型类别和原OBJ每个顶点的部位标签。当前交付训练代码，尚未训练真实识别权重。

## 数据准备

先按[缓存说明](meshvae-qwen.md)生成缓存，再编写[标签表](../../ai-mesh/examples/qwen-recognition-labels.example.json)、[数据清单](../../ai-mesh/examples/qwen-recognition-dataset.example.json)和[部位标注](../../ai-mesh/examples/qwen-recognition-parts.example.json)。示例仅展示格式，不是可用标注。类别和部位名称均可自定义，例如人物、椅子、车辆，以及头、躯干、手臂、腿、椅背、车轮；每个声明标签必须在训练集中有有效监督。只做类别时令`parts: []`并省略各行parts路径。

部位标签按原OBJ文件中`v`行的顺序填写，一行一个数组元素；数组首项对应第一个`v`（程序索引0）。不是面编号、UV编号或Blender当前编辑索引。`null`代表未标注，不参加损失；部位标注source_sha256必须与源文件及缓存相同。首版仅支持OBJ、官方编码ratio=1。缓存中的原顶点→token映射处理重排和焊接；焊到同一token的已知标签冲突直接报错。清理后移除或无法唯一匹配的点预测为null，报告覆盖率。训练过程不读取原坐标或面文件。

映射版预处理身份为`official-build-topology+seeded-padding+obj-mapping-v2`。旧缓存仍可用于纯类别任务，部位任务需要重新缓存；不同codec身份不能混训或套用旧适配器。当前官方上限仍为4096顶点，超过容量报错，未实现任意高模全量训练。

清单中的latent和parts路径相对于清单目录。每个基础asset_id只允许一条记录，同源SHA不可重复；同一个模型的不同姿态/版本应由数据准备阶段放在同一划分，程序不能自动识别不同文件的血缘。label_source必须明确human或dataset及标注来源，Objaverse抽样桶不自动视作真值。未确认的类别不应编入训练清单。只有类别标注的资产可与有部位标注的资产一起训练。

## 运行

从`subproject/retop/ai-mesh`运行，复用[独立环境及本地Qwen目录要求](meshvae-qwen.md)。本机已准备`/mnt/retop-qwen-venv/bin/python`。预检不加载Qwen，也不需要MeshVAE权重。

```sh
python -m meshcodec.qwen_recognition check \
  --dataset data/recognition/dataset.json --labels data/recognition/labels.json

python -m meshcodec.qwen_recognition --device cpu --dtype float32 train \
  --qwen /path/to/Qwen3.5-0.8B --config examples/qwen-mesh.json \
  --dataset data/recognition/dataset.json --labels data/recognition/labels.json \
  --epochs 10 --lr 0.0001 --part-weight 1.0 --output outputs/recognition-v1

python -m meshcodec.qwen_recognition --device cpu predict \
  --qwen /path/to/Qwen3.5-0.8B --checkpoint outputs/recognition-v1 \
  --latent data/recognition/cache/character-002.npz --output outputs/character-parts.json

python -m meshcodec.qwen_recognition --device cpu evaluate \
  --qwen /path/to/Qwen3.5-0.8B --checkpoint outputs/recognition-v1 \
  --dataset data/recognition/dataset.json --split val --output outputs/recognition-val.json
```

配置复用QwenMeshConfig；默认冻结MeshVAE和Qwen基础参数，训练输入桥与部位线性分类头。`lora_rank > 0`时同时训练Qwen指定层LoRA。总损失=答案平均交叉熵+part_weight×已标注几何token的平均交叉熵；每资产一步，未按原顶点数量加权。仅答案位置计算语言词表logits，全部有效几何位置仍参与骨干前向与反传。部位头读取答案之前的几何隐藏向量，训练答案不能被部位头看到；Qwen保持因果结构，MeshVAE已经提供几何上下文。

max_sequence_length需留出提示、边界、答案空间，例如完整4096个几何token应提高到8192（同时不能超过底模上下文上限）。超限报错，不截断源输入。仅支持FP32/BF16训练，尚无FP16混合精度、量化、梯度检查点或批量padding；2080 Ti和16GiB显存容量待实测，CPU示例不代表训练耗时承诺。

训练后只评估val，test需单独显式运行；缺val时记录不可验证。导出`qwen/adapter.safetensors`、`parts.safetensors`和manifest，绑定底模、codec、标签表、来源和文件哈希。纯类别包无parts权重。输出目录拒绝覆盖，不包含完整Qwen或优化器，不支持精确断点续训。

## 结果和验证

类别采用固定标签候选的平均答案NLL（含EOS）排序，分数越低越好，不是校准概率；这是闭集识别，没有未知类别拒识。部位输出`vertex_part_ids`及`vertex_parts`，索引对应标签表及原OBJ顺序；不生成新网格，不自动平滑部位边界。

评估提供类别accuracy、macro-F1、每类召回、混淆矩阵及移除几何的对照。部位按所有资产的标注且可映射原顶点合并统计accuracy/mIoU/混淆矩阵，另报标注覆盖率；mIoU只平均有真值或预测的类别，macro-F1包含声明的全部类别。部位对照清零latent但保留token数量，不能称为严格消除全部几何信息。顶点密集资产在合并部位指标中占比较高，尚无资产等权指标。

自测：`python -m pytest -q tests/test_qwen_recognition.py`。使用随机小配置的真实Qwen3.5网络和合成标签验证梯度、因果隔离、保存加载及命令流程；不证明人物/物体识别效果。真实训练仍需本地预训练Qwen、可靠类别/部位标注及独立留出资产。
