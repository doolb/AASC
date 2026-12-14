# Qwen直接生成完整MeshVAE latent

此入口为文字→Qwen因果连续latent→官方MeshVAE解码，不使用DiT。输入桥识别入口不替代它。输出仍是实验候选，未验证美术、动画、严格面数预算或通用生成效果。

## 环境与数据

独立环境安装 `ai-mesh/requirements-qwen.txt`；首轮Windows使用Python3.11、torch2.8.0+cu126、Transformers5.12.0、trimesh5.2.2。2080Ti使用FP16 autocast/GradScaler，冻结底模，增量参数FP32。三角面模型先转换为独立规范排序OBJ，原NPZ和划分不动。标注来源仍为AI弱标注，不是人工金标准。

以下命令从ai-mesh目录执行；Python替换为独立环境路径。完整权重与已获准修正的官方源码副本须单独提供。可从原官方checkpoint无损提取mesh_model参数形成VAE-only文件，必须记录新文件SHA；不下载或加载DiT参与训练。

```sh
python experiments/qwen-generation/prepare_dataset.py --source-root data/objaverse-static-v1 --annotations outputs/annotation-review-20261130/annotations.jsonl --output data/qwen-generation-v1
python -m meshcodec.qwen_generation_run --device cuda cache --repository ../official --config ../official/config.yaml --weights I:/ai/official-vae-only.pth --sources data/qwen-generation-v1/sources.json --output data/qwen-generation-v1/cache
python -m meshcodec.qwen_generation_run check --dataset data/qwen-generation-v1/cache/dataset.json --config examples/qwen-generation.json
```

缓存v2保存全部4096×64原始posterior mean及有效mask，不是只保留有效顶点的识别v1缓存。按配置中的官方均值/标准差在Qwen侧归一化；采样恢复原始latent尺度再decode。完整padding编码没有补零或丢弃。编码可恢复已有匹配缓存；坏样本记入rejected，不无声跳过。

## 试训与恢复

当前生成适配器格式为`qwen-meshvae-generation-v2`，不加载或迁移旧版适配器。完整latent缓存沿用原完整槽格式；识别入口与已存历史产物保留。新版增加文本顶点数量预测、有效/填充阶段条件与16步短自反馈历史训练；padding损失权重0.5，数量CE权重0.25。

```sh
python experiments/qwen-generation/run_first_training.py --qwen I:/ai/models/Qwen3.5-0.8B --dataset data/qwen-generation-v1/cache/dataset.json --config examples/qwen-generation.json --output outputs/qwen-generation-first-run --repository ../official --vae-config ../official/config.yaml --weights I:/ai/official-vae-only.pth
```

新版顺序为单资产64步、8资产64步、整批20轮。前两阶段必须通过训练损失与有效槽位MSE下降、16GiB峰值检查，以及纯文本自由生成的VAE闭环验收；失败停止并写pipeline.json。数量条件由文本预测，不向生成器传目标数量。验收数量容差max(2,目标的10%)、归一化点集Chamfer≤0.12、面非空、顶点使用率≥90%、非流形边/绕序冲突/重复退化面为0。小样本验证只用显式1/2件val，整批用全部val。源码不包含后台进程管理；Windows部署时用独立Popen启动并保留PID与标准输出日志，断开SSH不会主动终止训练。

每阶段有run.json、progress.jsonl、checkpoint-*、last.json、best.json、summary.json或failure.json。快照包含反馈投影、输出头、数量头、阶段投影、起始参数与LoRA增量，以及优化器、GradScaler、Python/Torch/CUDA随机状态、当前epoch内顺序和位置。底模不重复保存。resume需相同底模、codec、配置、数据与训练/验证选择；允许提高epochs/max-steps续跑：

```sh
python -m meshcodec.qwen_generation_run --device cuda --dtype float16 train --qwen I:/ai/models/Qwen3.5-0.8B --dataset data/qwen-generation-v1/cache/dataset.json --config examples/qwen-generation.json --output outputs/qwen-generation-first-run/full --epochs 20 --resume
```

CLI默认学习率1e-4、batch1、LoRA rank8、完整4608上下文预算、16GiB allocator预算。显存上限约束不代表整机显存总量：CUDA上下文及其他进程另占用；峰值allocated/reserved均记录。序列过长会拒绝，不自动截断。

起始软token采用非零小随机初始化。AMP若发现非有限梯度，会降低scale并重试同一资产，最多10次；不调用Adam更新、不推进step。重试次数与异常参数写入amp_retry事件；仍失败则停止，不使用非有限梯度继续训练。

## 评估与采样

启动器在训练完成后对val运行真实描述、移除描述、打乱描述的teacher-forcing对照，再用一条val描述自由生成4096槽位并解码。无源几何输入，不把teacher-forcing损失当生成质量，test保留未用。生成接口指定已保存的checkpoint目录：

```sh
python -m meshcodec.qwen_generation_run --device cuda --dtype float16 generate --qwen I:/ai/models/Qwen3.5-0.8B --adapter outputs/qwen-generation-first-run/full/checkpoint-XXXX --prompt "有四条腿的矩形桌子" --output outputs/free-latent.npz --temperature 0
python -m meshcodec.qwen_generation_run --device cuda decode --repository ../official --config ../official/config.yaml --weights I:/ai/official-vae-only.pth --latent outputs/free-latent.npz --output outputs/free-candidate
```

默认temperature=0。可选`--vertex-count N`提供明确顶点预算（不是面数）；验收命令`gate`拒绝这种显式数量输出，只接受文本自主数量预测。生成始终保留全部4096槽，由VAE原mask判断有效顶点。

解码先保存decoded.npz。预测顶点超过1024或边超过50000时停止面提取并保留失败报告，不截断成伪低模。通过时导出candidate.obj与基础拓扑信息。已有结构修复、合面仍是可选独立后处理，首轮不自动应用。低损失或watertight不证明形状正确；本轮人物极少，没有高低模配对，不能据此称重拓扑已学会。

参考：[Qwen官方0.8B权重](https://huggingface.co/Qwen/Qwen3.5-0.8B)、[Transformers Qwen3.5接口](https://huggingface.co/docs/transformers/model_doc/qwen3_5)。首轮固定Qwen revision `2fc06364715b967f1860aea9cf38778875588b17`，真实模型文件身份记录在run.json。
