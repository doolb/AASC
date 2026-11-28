# Objaverse 与 Drive 数据准备

- 需求：准备 100–300 件跨类别真实三角网格用于 codec 自重建；用户指定优先云端下载到 Google Drive，由 Colab 挂载使用。
- 设计：保存原始资产、来源许可与转换结果，目标容量默认 256 顶点/512 面；不将粗分类或静态自重建当动画重拓扑监督。
- 规格：见 `../spec/retop-triangle-token.md` 的数据流程伪代码；先规格后实现。独立子项目修改不影响 Offline 发布状态。
- 文件：新增 glb/objaverse 数据工具、测试、Colab 笔记本；更新 README、usage、goal、design/spec、todo/changelog。
- 自测：场景变换和镜像、索引/步长、拒绝不支持特性、损坏缓存、字节限制、去重与不交叉划分；用真实小样本读取原训练器。
- 兼容：仅已有 Python/numpy/torch；不新增 Blender 插件依赖。保留原 GLB，不改源网格。
- 性能：分片读取元数据，顺序下载且限制总字节；下载阶段不占 GPU。
- 风险：低容量可用资产与类别覆盖未知；Drive 授权可能需要用户交互；Colab GPU 与长训恢复尚未验收。
- 预计工时：数据入口与小批次验证约 1–2 小时，云端等待另计。
- 状态：正式 150 件已保存 Drive，数据完整性与云端训练器预检通过；未启动训练。

需求判级沿用 `analyze-requirement-level` enterprise：主 L5 数据流程，次 L6 输入输出契约；证据为“下载到 Google Drive”“Colab 训练”与前序批准的小批次数据接入。需求已明确，可开发，风险中；下放为 L4 的缓存→许可/容量筛选→转换→划分→归档→加载流程已写入 spec。已有声明是 Mesh.validate/read_dataset，新增定义是下载缓存、原资产溯源和三份相对路径清单；不另行触发代码翻译技能。

## 执行记录

- 新增 GLB/Objaverse 数据入口及 Drive 笔记本，不安装新依赖。23 项测试通过，129.78 秒；新增数据测试 10 项覆盖变换/镜像/交错共享 accessor、非法输入、缓存损坏、字节限额与划分不交叉。
- 首个元数据分片 5,000 件，元数据容量内 359 件，许可/静态筛选后 328 件。本地验证只下载少量候选：接受动物 160V/136F、角色 144V/72F、家具 184V/136F 各一件，另 2 件实际顶点超限。粗类别未经人工确认。
- 本地样本位于 `ai-mesh/data/objaverse-local-probe-v1/`（Git 忽略），三个划分各 1 件，均通过原 `read_dataset`；8,709 字节归档 CRC、9 项内容 SHA256、归档 SHA256 均通过。本地仅冒烟，不作为 150 件正式数据集。
- 独立内嵌源码笔记本 `outputs/colab-delivery/prepare-objaverse-drive-20261128.ipynb` 共 60,317 字节，SHA256 `d74c800f776777ce297e167909a3960b513fdc94c8a7a30114aaa31ee2dfdbed`；全部 Python 单元通过语法编译。
- 已上传并保存到用户 [Colab 笔记本](https://colab.research.google.com/drive/1Ky3g3xeuQMp0dmQGPwwKUjiySYVddVJN)，CPU runtime 成功加载源码；没有启动训练或购买算力。
- Drive OAuth 只选择文件权限后，`drive.mount` 返回 `ValueError: mount failed`，具体原因未确定。Google 授权页还请求照片、联系人等额外权限，未代用户全部勾选；已请求用户自行确认 Google 授权。正式 150 件数据尚未下载至 Drive，不能记为完成。
- 用户自行完成授权后，实际输出 `Mounted at /content/drive`。已运行正式下载单元；4 个分片合计 20,000 条元数据，静态/许可/元数据容量筛选后共 1,261 件候选，逐件下载转换进行中。

## 云端数据结果

- 正式接受 150 件、排除 178 件，`complete=true`；本次网络下载 212,072,515 字节（约 202.25 MiB），包含元数据和尝试过的原始模型，不是训练归档大小。
- 训练/验证/测试分别为 120/15/15。Drive 归档复制到 `/content/objaverse-static-v1/` 后，CRC、归档 SHA256、清单中的逐文件 SHA256 全部通过，三份清单均通过 `read_dataset`。
- 训练器报告仅 `reconstruct`，`category/parts/details` 均为 false；无虚构高低模配对或部位标签，未启动模型训练。
- 元数据粗类别计数：环境 21、物件 27、未分类 23、车辆 4、角色 15、装备 14、家具 17、机械电子 22、动物 7。该表是抽样记录，不是人工语义验收。
- 保存在 `MyDrive/ai-mesh/datasets/objaverse-static-v1/`，包含原始缓存、数值网格、来源/许可、拒绝报告、三份清单及训练 ZIP。浏览器执行证据保存在本机忽略目录 `outputs/colab-delivery/objaverse-cloud-proof-20261128.json`。
- 最终审计通过：150 个不同 UID、150 个不同规范几何指纹；三份清单与 provenance 划分逐项一致。实际顶点范围 4–256、面数 2–417；全部源许可标记为 `by`，保留作者和来源，许可版本未提供时不补造。
- `dataset.zip` 为 337,607 字节，SHA256 `af22b79087c44a6fd8e3148dc27f14bda8c7192aeff2e18805b6c295912c6ee5`。归档仅包含数值几何/清单/溯源，原 GLB 与贴图缓存在 Drive，因此训练归档远小于网络下载量。
- `drive.flush_and_unmount()` 已成功返回，输出确认 Drive 写入完成。临时审计单元曾因网页编辑器自动缩进报错，修正后审计及 flush 均通过，不影响已生成数据。
- 临时出错单元已删除，保留通过的最终审计单元；已终止本次 CPU runtime，并确认 `No active sessions`，随后关闭本次笔记本标签。Drive 中的笔记本与数据保留，链接可重新打开。文档 `git diff --check` 通过；未提交 Git。
