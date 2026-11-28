# MeshVAE 论文复现伪代码

日期：2026-11-28。最新状态：按用户要求停止自研，用户正在下载官方权重。仅实现未经测试的模型/输入骨架及配置；以下训练、存储和验收流程尚未实现，不是当前可用功能。依据 [设计](../design/meshvae-paper-reproduction.md)。

补充执行约定：默认不做几何清理/补洞；复现核心无额外面分类头。首次Colab先使用N=256的原数据与microbatch1、梯度累积4、20轮；模型宽度1024及8+8层保持，采用10%步数warmup和cosine，训练padding seed随epoch变化，评估seed固定。学习率以论文5e-4作为预检起点，非有限或不稳定时只根据训练集预检降档并记录。保存last完整恢复状态和best验证权重，test仅在训练完成选模后执行。可选补洞留作后续，不冒充已实现。

## 输入、变分编解码

```text
已有声明 → Mesh/read_mesh/prepare/write_obj、既有评估和来源SHA、旧MeshVAE独立保留
新增定义 → PaperMeshVAEConfig、PaperMeshVAE、独立paper-v2权重/latent身份
配置 → W1024、heads16、encoder8、decoder8、ratio4、latent64、edge32、bands16、max_degree50
源网格 + 固定容量N + seed → 校验容量/度 → 规范索引与归一化 → 原顶点/面覆盖记录
剩余N-V → 面积加权表面采样 → 坐标/法线 → 真实坐标最近原顶点索引owner
原顶点owner为自身 → 原邻接A按owner映射到全部slots → 排除自环
原顶点mask1 + 额外点mask0 → mask只作监督，不拼到输入暴露标签
每slot → PE(XYZ,16频) + PE(normal,16频) + 最多50个真实邻居XYZ拼接/零补
输入投影 → reshape[N/4,4W] → linear[4W,W] → CA(query,完整输入) → 8SA → norm
posterior → mean/logvar[-30,20] → 训练mean+std*noise / 评估mean → KL(mean维度)
latent → linear64到W → 8SA → reshape[N,W/4] → linear[W/4,W] → CA(query,latent) → norm
四组MLP → XYZ、Tanh normal、mask logits、edge features；无独立边/面分类MLP
频率/归一化/距离/logvar运算保持FP32稳定；attention/FF可AMP
```

## 连接与损失

```text
edge embedding → 前后等分space/time
d(i,j) → squared_distance(space_i,space_j) - squared_distance(time_i,time_j)
score(i,j) → d(i,j)-tau，tau默认0.6
全部上三角非对角点对 → 分块计算；不得用采样均值冒充全点对和
正边Lpos → sum softplus(-score)/Npos
负边Lneg → sum softplus(score)/Nneg
邻接loss → Lpos + 0.01*(Nneg/Npos)*Lneg；无正/负边时单独定义零项避免除零
有效原顶点坐标MSE + 有效原顶点法线MSE + 全slots普通mask BCE
总loss → 坐标 + 法线 + mask + 邻接 + 0.001*KL
分块损失和梯度 → 与小网格全矩阵逐项对照；padding监督范围写入manifest
```

## 提取、存储与训练

```text
pred mask logits>0 → 有效顶点 → 分块score>0且上三角 → 边集合
边集合 → 去重三边环 → 预测法线决定绕序 → 原始候选
超候选限额 / 无面 / 非有限值 → 明确失败，不增加上限掩盖连接误报
可选短环补洞 → 独立派生输出与新增面计数，不覆盖原始候选
checkpoint → 配置/源码SHA/模型权重/codec_id；latent仅z和变换/身份/覆盖元数据
resume状态 → optimizer/scheduler/scaler/RNG/epoch/step/data身份；原子写入并校验
固定split → train反传 → val选模 → test最终一次评估；不把测试标签用于调阈值
AdamW + warmup + cosine → AMP/GradScaler按硬件选择 → 有限梯度/clip → step
GPU预检 → 峰值allocated/reserved及时间 → 明确预算后训练 → Drive核验 → 释放实例
```

## 必要验收

```text
距离测试 → 对称/无自环、手算space-time值、正负loss梯度方向、分块与dense一致
输入测试 → 所有原元素参与、补点owner按坐标、邻居坐标未均值化、mask未泄漏
结构测试 → channel split顺序、4倍merge/split、全层有效梯度、维度与参数计数
提取测试 → 四面体/开口面/三边空环；oracle差异保留；不调用原件辅助解码
持久化测试 → 权重/latent身份拒错、磁盘独立解码一致、恢复后下一步一致
数据测试 → 原120/15/15 UID与SHA隔离、150件oracle失败全部统计
性能测试 → 小型CPU后真实Colab233M，显存不足显式报告，不宣称H100效果复现
```
