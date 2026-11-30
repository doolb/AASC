# 官方 MeshVAE 接入 Qwen 方案

状态：2026-11-29第一阶段代码已实现，接口与CPU闭环验证完成；预训练语义训练待数据与底模准备。

需求：将已有官方MeshVAE作为纯3D编码器接入Qwen，保留后续三维输出扩展。依据design/retop-triangle-token.md与spec/retop-triangle-token.md本日接入草案。

范围：扩展ai-mesh/meshcodec/bridge.py，新增official_meshvae_adapter.py、qwen_mesh.py、qwen_mesh_run.py、可选Qwen依赖/配置与tests/test_qwen_mesh.py；README及相关文档同步。首阶段网格描述/问答，输出网格另验收。

自测：维度/mask/标签对齐、冻结参数不更新但桥有梯度、模型身份错配拒绝、保存重载；真实Qwen前向和小样本过拟合分别记录。兼容：保留现有codec CLI和47项基线测试；CPU小模型与GPU4B分开验证。性能：记录有效token数、缓存成本、训练峰值内存/显存和耗时，不预先承诺16GiB可用。

风险：语义标注不足、桥未对齐导致无几何依赖、VAE自身拓扑错误、当前官方输入容量限制；避免原输入或参考低模泄漏到解码。预计接口实施1至2个开发日，训练时长由实际硬件和数据决定。待明确的数据与Qwen本地路径在实施时核查，先不下载。

## 实际交付（2026-11-29）

- bridge.py新增纯输入桥；official_meshvae_adapter.py实现官方权重只读适配、显式seed采样、全有效latent缓存与身份/数值哈希；qwen_mesh.py实现Qwen3.5语言骨干加载、文本组合、答案标签、可选LoRA、增量身份及保存加载；qwen_mesh_run.py提供cache/train/ask/evaluate命令。
- 新增requirements-qwen.txt、配置/清单示例、tests/test_qwen_mesh.py及usage/meshvae-qwen.md；旧双向桥和结构修复保持原功能。
- 用户明确允许独立安装测试依赖，环境 `/mnt/retop-qwen-venv`，Python3.14.7/torch2.14.0 CPU/Transformers5.12.0；未修改SQuadGen环境，未下载预训练Qwen权重。
- 首轮新增10项测试全部通过（171.41秒，包含首次依赖导入及同时CPU编码），随后完整57项回归通过（100.84秒）。覆盖因果首答案梯度、冻结底模、mask/上下文拒绝、缓存与增量完整性、跨划分泄漏、真实混合注意力Qwen、纯语言和多模态检查点语言权重逐值一致、CLI训练/问答/评估。
- 官方8333人物817点1626面通过新入口编码为817×64；原/处理点面数相同。缓存 `outputs/qwen-mesh-stage1-20261128/8333.npz`，codec_id `29ff23f0b9657ff1c603100a84ab6323b9c32635785bd917b3f6d1c19c39ce9a`，cache_id `850648a963c2280c39364d799ed27098c4eb79bf4cb8c51288595eae83157069`。
- 真实人物latent → 随机小配置Qwen3.5（23564参数）→ 输入桥（2272参数）完成4步更新及保存，loss 4.218399→4.201860→4.189727→4.180442，训练段3.14秒。结果同目录integration.json/tiny-qwen-input-adapter；仅验证接口与反传，不构成语义训练成功。
- 固定padding只保证本适配器对应环境采样可控，已记录topology哈希；不把旧CPU/GPU结果改写成严格对照。本轮没有运行完整DiT、Qwen输出低模或重新训练MeshVAE。

剩余：实际预训练0.8B/4B权重与可靠配对文本、资产级留出语义验收、16GiB实机性能、FP16混合精度/量化/KV缓存、输出桥与减面预算训练。代码入口不等于已交付这些能力。

补充验证：实际Qwen3.5的q_proj/v_proj LoRA目标层梯度测试1项通过（11.58秒），底模参数无梯度；共覆盖原47项和新增11项。原官方mesh.py SHA仍为434855043b6b3d442905e86e3b29d8861cf73fec08059c7185fd4f5d598f6c03。
