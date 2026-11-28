# Colab 三维 Codec 首次真实数据训练

状态：训练与评估已完成，生成质量未通过实际使用验收。本次调用现有 API，未修改训练核心。

需求：在已准备的 150 件 Objaverse 静态网格上，从随机初始化训练几何编码/解码底模，保存可复核权重及留出结果。无语义标签、无高低模配对，本轮不训练 Qwen 或 LoRA。

设计：使用默认 CodecConfig（width=128、32 个 mesh latent、256 顶点/512 面容量），完整输入；20 epochs、120 样本/epoch、seed=42、AdamW lr=0.001。每轮轮换 64/128/256/512/1024 全局 token。验证与测试各 15 件，不参与优化。

规格伪代码：
```text
连接免费 T4 → 检查真实 CUDA 设备和显存 → 恢复已校验源码与数据
固定种子初始化模型 → 测量验证集初始损失 → 释放初始模型
调用既有 train API，20 epochs → 保存完整权重、配置、训练历史至新目录
复制 checkpoint 到 Drive → 校验文件 SHA256
对 val/test：计算给定真实数量的诊断损失 + 自由预测数量/坐标/连接
保存全部候选 OBJ、基础网格检查报告、聚合评估与运行环境
记录不合格候选，不将损失下降视为重拓扑成功 → Drive 同步 → 释放 GPU
```

受影响文件：本任务、goal.md、三角面 design/spec、todo、usage、changelog；运行脚本与云端 notebook/结果保存在独立实验目录。现有 meshcodec 模型/优化器实现不变。

自测与兼容性：数据归档/逐文件 SHA256；CUDA 可用性；训练损失有限；checkpoint 重载；验证/测试全部读取和自由解码；Drive 结果哈希。现有核心 23 项 CPU 测试已通过，本轮无核心改动，不重复无关测试。

性能：记录设备名称、物理显存、训练耗时、PyTorch 峰值 allocated/reserved；只代表当前小容量网格，不外推到百万面高模。

## 实际结果

- Tesla T4，CUDA 可见显存 15,637,086,208 字节（14.56 GiB）；Python 3.13.16、PyTorch 2.14.1+cu130、CUDA 13.0。模型 849,934 参数；未加载 Qwen、SQuadGen 或 LoRA。
- 20 epochs / 2,400 steps，五档 global_count 全部训练，训练用时 122.774 秒。首轮平均训练损失 7.917012，末轮 6.097749。
- PyTorch 峰值 allocated=69,987,328 字节（66.75 MiB），reserved=102,760,448 字节（98 MiB）。不包含全部 CUDA 上下文/驱动占用；数据最大仅 256 顶点/417 面，不证明高模可在 16GiB 内训练。
- 验证集损失：相同 seed 未训练基线 8.151434 → 6.830527；坐标 MSE 0.233994 → 0.161890（规范坐标、真实数量条件）。测试损失 7.129871。该损失与自由预测数量后的输出质量分开报告。
- 默认 global_count=256 自由解码：val 基础检查通过 2/15、test 0/15；数量同时正确分别为 2/15、1/15。顶点数量 MAE 为 61.4、60.867；面数量 MAE 为 53.4、60.6。
- val 有 13 件重复面、11 件非流形边、13 件面数不符；test 分别为 12、12、14 件。固定展示验证清单前 3 件，观察到明显收缩/扁平化，基础检查通过的盒体也未保形。基础检查不包含表面距离、自交、动画或美术质量。
- val 五档 token 损失约 6.820–6.832，每档仅 2/15 通过基础检查。本次未显示增加 token 能解决失败，不据一次短训断言架构永远不可行，也不以损失下降宣称泛化成立。
- 原样保存全部 30 个留出候选及 quality JSON；checkpoint 重载后每个权重张量完全一致。78 个实验文件在 Drive 逐一 SHA256 校验通过；复现 notebook 的 7 个代码单元及后处理脚本通过本地语法检查。

Drive：`MyDrive/ai-mesh/runs/codec-objaverse-e20-20261128T080648Z/`。含 `checkpoint/{model.safetensors,manifest.json,history.json}`、环境/基线/评估/summary、全部候选、两张 PNG、源码 ZIP、训练脚本与 `experiment.ipynb`。

完整实验包位于上述 run 目录同级，名称 `codec-objaverse-e20-20261128T080648Z.zip`，3,579,091 字节，SHA256 `1f1e717c86e42f5d9e0c322c457c2990e547d79aa27cd73da61ea2bd8f950985`。权重 SHA256 `a0dcf8cdb6077d2591ce736b3b43527725070e4185cd6d6d6b1090bdf25ebb9b`；codec_id `c77e00b934b7488d267cce488f989e4aba18207ea697816e5782a5522bda2225`。

本地证据：`ai-mesh/outputs/colab-delivery/training-cloud-summary-20261128.json`、`training-cloud-output-20261128.txt`、`validation-comparison.png`、`training-curve.png`。Drive 完整实验包已核对 SHA256，flush/unmount 返回成功。

GPU 已释放：第一次终止操作遇到 Colab 前端 `tunnelEndpoint` 空值错误，刷新笔记本后重试成功；Manage sessions 明确显示 `No active sessions`，随后关闭本次 notebook 标签，保存 `runtime-release-20261128.json` 证据。未购买算力。

结论：云端训练/保存/重载流程通过，几何重建质量不合格。下一步针对收缩、序列对应与重复连接做误差分解和结构/损失对照，再扩大数据；当前权重仅为研究基线。

风险：120 件不足以证明泛化；当前训练器只在末尾保存，无中途恢复；固定序列顶点/面连接可能平均化或退化。训练失败保留错误与已完成结果，不伪称成功。预计训练和验收 10–30 分钟，取决于 Colab 分配与运行速度。
