# MeshFlow解码结果结构修复

该入口处理已保存的官方MeshVAE `decoded.pt`，不读取模型权重或启动训练。它是独立提取实验，不改变官方默认推理。当前仅支持调用方明确指定的封闭模型；开放模型不能用 `closed` 伪装成通用修复。

首轮7件10组基础结构检查全部通过，8组参考面集合完全一致；两组肩甲采样仍有局部对角线不同。见[实际结果](../task/2026-11-28_MeshFlow结构约束提取修复.md)。原高模重新编码仍需要另行处理官方已撤销的padding输入修正，本入口不会自动应用它。

本机已有兼容环境 `/mnt/SQuadGen/.venv/bin/python`。除基础torch/numpy外，实验需要SciPy（含MILP）、trimesh；批量读取YAML需PyYAML，预览需matplotlib，表面评估沿用本项目meshvae_run依赖。默认工程requirements不增加这些可选依赖，本次没有安装新包。

从 `/mnt/AASC` 执行：

```sh
/mnt/SQuadGen/.venv/bin/python subproject/retop/ai-mesh/repair_meshflow.py --input subproject/retop/ai-mesh/outputs/meshvae-official-diagnostic-20261128/result --output subproject/retop/ai-mesh/outputs/my-structured-repair --topology closed
```

单个文件无需参考网格：

```sh
python repair_meshflow.py --input /path/decoded.pt --config /path/config.yaml --output /path/new-result --topology closed
```

批量入口从归档config读取固定tau与连接嵌入缩放；可学习tau必须显式用 `--tau` 提供实际值。`--candidate-margin` 默认0.2，`--time-limit`默认60秒；候选边/面各最多50000。输出目录必须不存在，防止覆盖原结果。`--no-preview`可关闭预览，仍保留报告。

原生求解器在独立子进程中执行并关闭presolve；父进程给time_limit另加10秒启动/返回余量，超时终止回收。整体程序还包含候选构造、表面评估和绘图时间，不能将单次求解限制当作全命令时间上限。

输出包括各样本的修复JSON、OBJ/GLB、归一化及原尺度候选（批量模式）、五视图及汇总校验清单。修复阶段不接收参考面；批量模式只在候选生成落盘后读取原模型用于评估，不能把评估真值当成推理条件。

状态：`unchanged`为原连接已通过基础检查；`repaired`为结构提取通过边/顶点邻域与绕序检查；二者均不证明无自交或动画可用。`validation_failed`、`no_feasible_solution`、`candidate_limit`、`unsupported_mode`和`error`均不是成功；失败候选单独命名保留。退出码0表示全部样本基础检查通过，1表示至少一件失败，2表示命令/配置错误。

自测：

```sh
PYTHONPATH=subproject/retop/ai-mesh /mnt/SQuadGen/.venv/bin/python -m unittest discover -s subproject/retop/ai-mesh/tests -p test_meshflow_repair.py -v
```
