# 官方 MeshVAE 接入 Qwen：第一阶段

输入纯三维网格，输出文字描述/问答：官方MeshVAE → 64维连续latent → 可训练输入桥 → Qwen3.5语言骨干。图片编码器不参与；尚未实现通过Qwen输出低模，也没有新的语义对齐预训练权重。既有结构修复保留，语言接入不会自动消除VAE拓扑错误。

## 环境与模型

以下命令从 `subproject/retop/ai-mesh/` 执行，使用独立Python环境：

```sh
python -m pip install -r requirements-qwen.txt
python -m meshcodec.qwen_mesh_run --help
```

Transformers固定5.12.0。Qwen必须是本地完整Hugging Face目录，包含config、safetensors、tokenizer及chat template；支持Qwen3.5 dense，包括官方多模态权重中的语言部分。仅加载语言参数，缺失语言参数时失败，不以随机参数补齐。不支持GGUF、MNN、MoE、量化训练或跨GPU自动切分，不自动下载权重。

官方MeshFlow副本、权重及输入修正见 [CPU实验说明](../../ai-mesh/experiments/meshflow-public-characters/README.md)。适配器只接受该版本已验证的输入修正副本，不修改原仓库。权重、源码、配置、预处理、采样seed和数值库版本绑定codec身份；Qwen底模、tokenizer和chat模板文件按SHA绑定，移动目录不改变身份。

## 缓存网格

```sh
python -m meshcodec.qwen_mesh_run --device cpu --threads 2 cache \
  --repository /path/to/patched-meshflow \
  --config /path/to/config.yaml --weights /path/to/model.pth \
  --input /path/to/character.obj --output data/qwen-mesh/character.npz
```

缓存只有latent及来源/规范化元数据，不藏原顶点/面。官方预处理可能焊接重复点、移除无效面，会记录前后数量；源超过当前4096顶点或预处理后邻接度超过50会失败，不静默抽样。只编码，不为语言训练再解码网格。

2026-11-29增加OBJ原始v行到latent的索引映射，预处理身份升级为obj-mapping-v2；不保存源坐标/面。旧缓存可继续使用旧身份的类别/问答适配器，但不能混入新codec缓存。部位识别需新映射，训练和标注要求见[类别与部位识别](meshvae-qwen-recognition.md)。

适配器显式固定padding表面采样Generator并记录topology输入哈希，与先前未固定padding的实验使用不同codec身份，旧 `.pt` 不能直接当作新缓存。latent长度不是可控输出面数。缓存后结束MeshVAE进程，训练Qwen时只读NPZ，减少同时常驻底模的内存。

## 数据与训练

填写 [清单示例](../../ai-mesh/examples/qwen-mesh-dataset.example.json)。latent路径相对于清单目录，每行含asset_id、split、prompt、answer。答案需要可靠标注；同一资产的姿态/增强必须使用相同asset_id且处于同一划分。程序拒绝相同源SHA跨划分，但不能自动识别不同文件是否来自同一基础资产。

```sh
python -m meshcodec.qwen_mesh_run --device cpu --dtype float32 train \
  --qwen /path/to/Qwen3.5-0.8B \
  --config examples/qwen-mesh.json --dataset data/qwen-mesh/dataset.json \
  --epochs 10 --lr 0.0001 --output outputs/qwen-input-bridge-v1
```

CPU命令只是接口示例，预训练模型成本需实测。GPU可用cuda；BF16仅用于支持的GPU。首版训练支持FP32/BF16，明确拒绝FP16训练；推理额外支持FP16。尚未验证2080 Ti或16GiB下4B训练，没有自动混合精度、量化或梯度检查点。

默认只训练输入桥。配置lora_rank设为正数（如8）可训练指定语言层LoRA，默认q_proj/v_proj是混合架构的完整注意力层，未覆盖全部线性注意力投影。清单记录实际目标层及rank/alpha；这是本项目增量格式，不是PEFT格式，不能跨底模复用。冻结语言参数，但保留前向自动微分。

单资产batch，全部有效几何token参与；只监督答案与终止token。几何/提示不计算答案损失，超出max_sequence_length报错，不截断输入。尚未实现重采样压缩。

输出adapter.safetensors和manifest.json，仅包含桥/可选LoRA；拒绝覆盖已有目录。记录loss、验证答案NLL、数据指纹、耗时；不保存优化器状态，不支持精确续训。无val样本则显式标记不可验证。

## 问答与评估

```sh
python -m meshcodec.qwen_mesh_run --device cpu ask \
  --qwen /path/to/Qwen3.5-0.8B --adapter outputs/qwen-input-bridge-v1 \
  --latent data/qwen-mesh/character.npz --prompt '描述模型的主要部位。' \
  --max-new-tokens 64 --output outputs/character-answer.json

python -m meshcodec.qwen_mesh_run --device cpu evaluate \
  --qwen /path/to/Qwen3.5-0.8B --adapter outputs/qwen-input-bridge-v1 \
  --dataset data/qwen-mesh/dataset.json --split val \
  --output outputs/qwen-validation.json
```

问答使用greedy解码，每步完整前向、不使用KV缓存，长输出较慢。必须加载匹配增量。评估真实几何、移除几何、替换其他资产几何的答案NLL；替换长度可能不同，是输入依赖诊断而非严格单变量实验。单资产时没有替换对照。这些数值不是语义正确率，需要独立留出验收。

自测：`python -m pytest -q tests/test_qwen_mesh.py`。真实Qwen3.5小配置随机网络只验证接口、梯度、加载和存储；不能用其loss下降声称预训练Qwen已理解三维。
