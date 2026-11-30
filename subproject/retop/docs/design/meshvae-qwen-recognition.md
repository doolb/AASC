# MeshVAE＋Qwen 类别与部位识别

2026-11-29：用户先要求训练识别，随后明确先写代码，并追加本轮包含部位识别。本轮不下载底模、不进行真实数据训练；使用既有独立环境做小模型自动测试。

输入官方MeshVAE缓存和明确标注，输出整模型类别及原网格各顶点的部位标签。复用Qwen输入桥及可选LoRA；类别使用语言答案监督，部位由Qwen对应几何位置的隐藏向量经过分类头预测。MeshVAE latent已经聚合几何上下文；Qwen仍按因果顺序，当前不改成双向模型。

扩展缓存source_vertex_to_token映射，按实际预处理后的规范化坐标检查对应，距离超差/对应含糊标记未覆盖。仅ratio=1支持一点一latent部位监督。焊接点标签冲突、源SHA不匹配、未知标签或长度错误拒绝；不猜填部位标签。旧缓存可用于类别，缺少映射时不能做部位识别。

原索引明确使用OBJ源文件v行顺序，避免UV拆点/加载器重排错位；非OBJ仅开放类别接口。加载器顶点数和源v行数均检查官方容量。映射扩展绑定新codec身份，不能与旧身份混训。

标签表固定classes/parts；标注明确人工确认或可靠数据集来源，不把Objaverse sampling_bucket自动当真值。文件名、作者名、真值类别/部位不作为推理输入。基础资产与源SHA隔离train/val/test；训练不使用test选模。类别以候选答案平均NLL排序，是闭集识别，分数不称作校准概率。

提供check/train/predict/evaluate：独立识别包保存原桥/LoRA增量、部位头、标签表、模型身份、训练记录与哈希；拒绝覆盖，无val明确报告，未保存优化器不声称精确续训。联合训练复用现有模型和增量接口，新增类别/部位加权循环。

评估类别accuracy/macro-F1/每类召回/混淆矩阵及无几何对照；部位报告标注且可映射顶点的accuracy/mIoU/混淆矩阵及覆盖率，未标注或未映射顶点不计分。部位置零几何对照仅检验输入依赖，不等同严格消融。首版无部位边界平滑、骨骼推断或低模生成。

文件：新增ai-mesh/meshcodec/qwen_recognition.py、标签/数据清单示例、tests/test_qwen_recognition.py；扩展official_meshvae_adapter.py的索引映射；更新README、usage、design/spec/todo/task/changelog。原通用Qwen接口与结构修复保留。

完成状态：代码与8项新增测试已完成。真实8333人形817个原顶点预处理映射覆盖100%，仅对齐验证。全套66项首轮65通过、1项旧结构修复返回no_feasible_solution；未改该模块，单独复测通过，原因未确定。真实标注、预训练Qwen与留出识别效果仍待准备/验证。

## 后续生成与四边化可行性（2026-11-29，尚未实现）

**最新约束覆盖下述早期建议：用户随后明确“1不用dit”。生成路线确定为Qwen自回归→几何输出头→MeshVAE解码，不使用DiT，也不要求原版DiT的粗几何/RoPE输入。**文字走Qwen文本入口；图片需加载视觉编码分支；生成历史latent投影回输入embedding，输出连续latent分布及长度/结束控制。需专门的生成配对训练，不能把当前识别输入桥或分类头当成生成器。连续回归容易平均化，应评估概率输出头或另行训练的量化表示，不宣称普通文本token直接兼容MeshVAE。当前识别缓存只保留有效latent；生成训练必须重新明确完整槽位/有效mask与解码器契约，不能把有效latent随意补零后声称等价。第2项局部合面已获实施确认，独立进度见[后处理设计](meshflow-quad-postprocess.md)。

用户询问Qwen后续文生/图生3D以及MeshFlow输出的近矩形三角面对合并。本轮只核查与记录方案，未授权新的运行时代码修改。当前识别路径只有MeshVAE→Qwen输入桥；识别监督不会自动获得Qwen→几何生成能力。

建议分阶段路线：文字/图片→Qwen语义条件，同时由3D生成前端产生粗几何→MeshFlow DiT细化→MeshVAE解码。原版MeshFlow的RoPE仍依赖输入网格/点云，图片使用可选DINOv3条件，不能把Qwen文本投影到相同维度就视作兼容。新增Qwen条件适配器需文字/图像与3D配对训练；图生还需恢复本工程当前未加载的视觉分支或采用独立图像编码器。也可长期训练Qwen直接条件生成MeshVAE latent，但需生成目标、有效token/长度建模与无原几何条件训练，不能直接复用当前分类头。

近期可独立实施最终导出前的三角面→混合三角/四边面后处理：沿共享边枚举恰好两面的相邻三角形，四个唯一顶点，凸、无交叉、绕序一致；检查法线夹角、平面偏差、四内角接近90度及长宽比。保护现有UV缝、硬边、材质与可选部位边界；矩形度只作为评分之一。按候选质量做不重叠配对，每个三角形最多使用一次；剩余三角形保留。保留既有结构修复，问题区域不通过合面掩盖。

模块放在DiT→MeshVAE→现有结构修复之后，不改变官方权重或三角连接解码器，不需要训练或四向场，可在CPU执行。非共面四边形的重三角化可能改变表面与UV插值，应限制误差并比较两种对角线。输出OBJ/BLEND等能保留四边面的格式；当前三角专用内部接口不直接改为变长面。导出目标若自动三角化，应额外检查结果。

验收区分多边形数、三角等价数与顶点数。例如1000个三角形合成500个四边形，顶点数不变，渲染通常仍为1000个三角形；不声称减面性能收益或人物动画环线自动合格。先用肩甲/平面/折面/UV缝/人物关节验证合面率、拓扑、表面及属性误差；具体阈值通过测试确定。

依据：[MeshFlow官方仓库](https://github.com/facebookresearch/meshflow)及本机meshflow_pipeline.py的run/sample_surface_points；[Blender join_triangles](https://docs.blender.org/api/current/bmesh.ops.html#bmesh.ops.join_triangles)可作为基线，不替代质量验收。

## 无DiT生成训练显存预算（2026-11-29，未实测）

预算前提：先做文生3D，batch=1，约4096个几何latent token加短文本；冻结MeshVAE，预先缓存完整生成目标，训练时不同时常驻VAE编码/解码；几何位置仅计算低维输出头，不展开全部语言词表；FP16混合精度、梯度检查点和硬件兼容的注意力后端均需另行实现验证。采用LoRA rank8–16，只训练适配参数，不包含图像编码器联合训练或解码表面损失反传。

粗略规划范围（GiB，非本项目测量）：0.8B桥/几何头+LoRA约8–12；4B FP16底模+LoRA约16–24；4B 4-bit底模+LoRA约10–16。低端取决于算子和内存优化；2080 Ti 22GB不保证4B非量化长序列可装下，16GB优先0.8B验证，4B优先评估QLoRA。显存峰值还应留运行余量，不能仅按权重大小确定能否训练。

仅输出头训练若能缓存冻结骨干特征可更省；但训练latent反馈/输入桥时梯度仍需穿过冻结Qwen，冻结权重不等于无激活内存，因此不承诺大幅降低峰值。图生增加视觉token和视觉模块开销；可以冻结视觉编码器并预缓存特征及位置元数据，不能固定估算为增加某个GB数。

按名义参数量估算：0.8B/4B的FP16权重约1.49/7.45GiB，FP32约2.98/14.90GiB；实际仅语言分支参数量有差异。典型全参数AdamW混合精度按18字节/参数，4B仅模型状态约67GiB，另加激活和临时内存，规划80GB级或多卡，不作为16/22GB路线。4096×64 FP32 latent仅1MiB，不能据此推断训练显存。

当前代码固定eager注意力、训练拒绝FP16，尚无量化和梯度检查点，生成输出训练尚未实现，上述估算不能套用为现有脚本实测。2080 Ti按FP16路径设计，不依赖原生BF16；常规FlashAttention-2 CUDA后端支持Ampere及更新架构，Turing需另验兼容实现，不能直接照搬新显卡配置。

依据：[Qwen0.8B配置](https://huggingface.co/Qwen/Qwen3.5-0.8B/blob/main/config.json)、[Qwen4B配置](https://huggingface.co/Qwen/Qwen3.5-4B/blob/main/config.json)、[HF训练内存组成](https://huggingface.co/docs/transformers/v4.57.1/model_memory_anatomy)、[量化硬件条件](https://huggingface.co/docs/transformers/v4.57.1/quantization/bitsandbytes)、[FlashAttention支持范围](https://github.com/Dao-AILab/flash-attention#nvidia-cuda-support)。区间为工程估算，并非上述来源给出的Qwen3D训练基准。

## Colab资源复核（2026-11-29）

实际登录浏览器可打开笔记本；新建独立诊断笔记本，T4连接被账号usage limits拒绝，不能开展本次GPU容量验收。没有实测显存或启动训练。待配额恢复或用户明确选择其他设备后继续；不自动购买算力。Drive当前文件尚未复核，之前归档记录不作为本轮存在性验证。见[检查记录](../usage/ai-mesh-colab.md)。

## 远端训练设备（2026-11-30）

用户指定192.168.1.101替代受限Colab。已验证RTX2080Ti 22GiB及现有CUDA环境的FP16小矩阵反向；最新代码在I:/ai/retop-qwen-20261130。尚无完整训练显存实测，未安装Transformers或启动训练。用户要求后续不保留远端SQuadGen，须准备不依赖其目录的独立Python/CUDA环境后清理；历史源码和实验文档保留，不将该要求扩展为删除其他机器或Git历史。
