# 公开角色测试伪代码

## 代码归档与Git交付（2026-11-28）

```text
已验证的CPU入口和诊断/评估脚本 → ai-mesh/experiments/meshflow-public-characters/
配置 + 角色清单 + 来源URL/SHA + 单行输入修正说明 → 同一实验目录
下载的官方源码/角色网格/权重 + 运行输出 → 保持忽略，不进入Git
实验README → 指引独立准备官方副本、校验并修正副本、下载已固定输入
主README → 链接实验入口、实际失败边界、CPU耗时
CPU入口 → 继续使用已有weights/output参数，不改变模型或修复逻辑
检查完整ai-mesh自测 + 暂存文件大小/凭据/依赖 → 仅提交本会话AI重拓扑范围
共享文档 → 暂存AI新增内容，其他CSI删除与工作区改动保持未暂存
```

```text
固定 RigNet 提交 → 下载 quick_start/*_ori.obj、README、LICENSE
对每个源文件：保存 URL / SHA256，读取真实 v/f
审计顶点数量、三角面、度、边界、多面共边和绕序
选择容量内的不同角色 → 保存名单，再运行模型
复制官方代码至独立实验目录
断言原 mesh.py 哈希 → 仅修改 face_vertices 到 m.verts[face_vertices]
保存补丁及前后哈希；不改变原仓库和权重
加载官方 MeshVAE → 固定 seed=42 → 编码均值 → 解码 → 保存预测
原始提取 → 保存，审计；失败也保留
若输入已确认封闭：调用现有结构约束提取入口
否则：记录开放表面修复不支持
独立比较表面、结构和五视图 → 保存报告，记录运行环境
若使用 Colab：归档结果并终止本次运行会话
```

仅新增实验脚本和记录，现有修复产品代码保持不变。

```text
实际执行：prepare.py 审计17源文件 → package_test.py 固定5个角色
新副本 diagnostic.py → Colab T4 冻结重建5件 → collect.py 下载并校验60文件
closed-input 只收录3个边连接封闭且原顶点link合法的参考
既有 repair_meshflow.py → 1 repaired，2 validation_failed；退出码1为实际失败汇总
evaluate.py → 5件形状指标和五视图，失败候选标红非法顶点
开放角色 → 记录 unsupported-open-or-nonmanifold
原官方目录身份不变 → 终止本次GPU会话 → No active sessions
```

记录平均表面误差与结构状态分别评估；红色点为候选顶点邻域不合法位置，不是语义标注。此次没有改变产品接口与修复实现。

```text
用户追加本地CPU验证：新实验脚本 cpu_inference.py，默认先测8333
构造官方VAE且不自动读取权重 → mmap读取官方bundle → 按官方前缀提取VAE state
strict + assign加载已验证权重，释放初始化参数，避免同时常驻两份VAE参数
保留正常构造的非持久buffer；断言所有参数均为CPU FP32
固定2线程/seed42/官方输入4096槽位，CPU编码均值 → 解码 → 官方提取
独立 cpu-result 输出，报告耗时、RSS、版本和与GPU FP16的几何差异
若首件容量允许，可按同一参数追加其余4个角色；不覆盖GPU结果
```

CPU实际完成首件8333：严格加载、有限值、OBJ/GLB导出和事后修复均执行；encode/decode113.34秒，CPU提取1713面，修复1636面但3个顶点link非法。只复测这一件，不把GPU的5件计作CPU实测。CLI提供独立weights/output参数，保留旧结果。
