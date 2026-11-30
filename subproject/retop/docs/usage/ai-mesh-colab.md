# 在 Google Colab 运行三维 Codec 训练

## 233M 十倍档（2026-11-28）

配置为 `examples/large.json`：233,088,782 参数，约为中型的 9.97 倍；FP32 张量约 889.16 MiB，输出仍为 256 顶点/512 面。当前大模型实验先做 5 轮覆盖全部全局档位，不是收敛模型或等量训练规模对照。

```sh
python -m meshcodec.refine --config examples/large.json --dataset /content/objaverse-static-v1/train.json --validation /content/objaverse-static-v1/val.json --output /content/my-large-run --epochs 5 --interval 5 --lr 0.000003 --device cuda
```

训练前在最大训练资产上检查同输入单步目标，采用 3e-6；旧 3e-4 在新规模下出现明显损失上升，不直接照搬。T4 的 1024 全局 token 完整更新预检峰值 allocated 约 5.09 GiB、reserved 约 5.62 GiB；只代表 398 面训练资产，不保证真实高模显存。大模型必须重新训练，不能装载旧中型权重。最终保存路径和质量见 [十倍扩展任务](../task/2026-11-28_三维Codec十倍参数扩展.md)。

已完成的 5 轮实验目录为 `MyDrive/ai-mesh/runs/codec-large-e5-20261128T095031Z/`，权重位于 `training/epoch-0005/`，约 889.22 MiB。下载源码 `source.zip` 和整个 checkpoint 目录，运行说明以 `RUN_README.md`、实际脚本及 `experiment.ipynb` 为准；源码归档内 README 保留打包时历史内容。`*-reports.zip` 仅含报告、候选、源码和复现文件，不包含权重。实际训练约 7 分 45 秒，峰值张量显存约 5.10 GiB；验证/测试均未通过基础检查，属于研究候选。

## 扩大模型与周期保存（2026-11-28）

新配置 `examples/medium.json` 为 23,384,846 参数，FP32 张量约 89.21 MiB、mesh latent 为 128×384；输出仍为 256 顶点/512 面。新增编码/解码深层块，旧默认结构保持兼容。实际 LLM/Qwen 接入暂缓，这里训练完整纯 3D codec。

20 轮实训已完成：`MyDrive/ai-mesh/runs/codec-medium-e20-20261128T092704Z/`。选择的权重为 `training/epoch-0020/`（89.23 MiB），另保留第 10 轮；`source.zip` 是本次训练源码，`experiment.ipynb` 为独立复现入口，`setup-medium.py`/`train-medium.py`/`report-medium.py` 是实际执行脚本。`summary.json`、`evaluation-*.json`、`candidates/`、对比图和 SHA256 清单包含完整证据。`*-reports.zip` 仅归档报告/源码/候选，**不含权重**。另一台机器使用时下载 `source.zip` 及所选完整 checkpoint 目录，不要只复制 `model.safetensors`。

训练用时 544.15 秒；val/test 自由点集误差比旧模型降低约 41%/37%，但基本检查均为 0/15，尚不可用于实际重拓扑。只代表小网格实验，未验证真实高模或人物动画。

使用新源码的独立 GPU runtime，在 `/content/codec-medium-source/ai-mesh` 下执行：

```sh
python -m meshcodec.refine --config examples/medium.json --dataset /content/objaverse-static-v1/train.json --validation /content/objaverse-static-v1/val.json --output /content/my-medium-run --epochs 20 --interval 10 --lr 0.0003 --device cuda
```

`epoch-0010/`、`epoch-0020/` 为标准完整权重；`run.json` 的 `best_checkpoint` 按最小验证目标选择，测试集只在选择后评估。云端编排回调每十轮同步 Drive 并逐文件校验；单独运行 CLI 不会自动挂载或同步 Drive。warm start 使用 `--checkpoint <权重目录>` 替代 `--config`，输出必须为新目录；不恢复优化器动量或随机流。

原 `train` 入口仍只在训练结束保存；下文首轮实验的限制只对应该旧入口。新版最终结果与保存路径见 [扩大模型任务](../task/2026-11-28_三维Codec抗收缩再训练.md)。

更新：2026-11-28。已在 Colab Tesla T4 完成首轮 Objaverse 20 轮训练、权重保存/重载与留出评估。训练流程通过，几何重建质量不合格；完整结果见 [首次训练记录](../task/2026-11-28_Colab三维Codec首次训练.md)。以下复用已有 CLI，不要求整个 AASC 工程或 SQuadGen。

本轮结果在 Drive：`MyDrive/ai-mesh/runs/codec-objaverse-e20-20261128T080648Z/`，同级 `.zip` 是完整实验包。权重位于 `checkpoint/`，配置和数据指纹在 `manifest.json`/`environment.json`，结果在 `summary.json`、`evaluation-*.json`、`candidates/`；`validation-comparison.png` 展示验证清单前 3 件，`training-curve.png` 展示训练损失。模型约 0.85M 参数，val/test 基础检查通过 2/15、0/15，不能作为可用重拓扑模型。

重跑时在 Colab 打开该 run 内的 `experiment.ipynb`，选择 GPU 后按顺序执行；已有数据直接读取，无需重新下载。它内嵌本次源码，使用现有 `MyDrive/ai-mesh/datasets/objaverse-static-v1/`，每次从随机初始化生成新的时间戳 run。该笔记本不是继续训练入口；当前训练器没有全量断点恢复。旧数据准备笔记本追加了本次执行记录及卸载单元，查看历史即可，不建议对历史笔记本直接“全部运行”。

首次账号核查（数据准备之前）：Gemini 显示 Pro 标识；Colab 定价页显示余额 0 compute units。运行时设置中 T4 可选，H100/G4/A100/L4 禁用。公共示例选择 T4 后，状态明确显示 `Python 3 Google Compute Engine backend (GPU)`；当时仅检查连接，没有执行训练。系统 RAM 显示约 12.67GB，这不是 GPU 显存；未通过 CUDA 命令查询显存。完成检查后释放测试 runtime。余额与 GPU 分配均是当时状态，不保证后续配额。

## 1. 上传源码并检查 GPU

### 先在云端准备数据（下载阶段使用 CPU）

新增 [数据准备笔记本](../../ai-mesh/notebooks/prepare_objaverse_drive.ipynb)。本机另生成了带内嵌源码的 `ai-mesh/outputs/colab-delivery/prepare-objaverse-drive-20261128.ipynb`，上传该版本后不需要再上传源码 ZIP，也不含账号信息或数据集。

本次已保存到 [用户的 Colab 笔记本](https://colab.research.google.com/drive/1Ky3g3xeuQMp0dmQGPwwKUjiySYVddVJN)。用户完成 Google 授权后，CPU 已完成 150 件正式数据：训练 120、验证 15、测试 15；归档 CRC/SHA256、逐文件 SHA256 和全部样本读取均通过。数据位于下述 Drive 目录，后续无需重新下载。

新会话从源码单元开始，挂载 Drive 后运行数据单元会显示已有 summary，再运行归档复制/预检单元即可。当前会话不要重复解压源码覆盖 `/content/ai-mesh`，也不要重复解压覆盖 `/content/objaverse-static-v1`；已有本地目录可直接复用。挂载失败时只重跑 `drive.mount`，以 `Mounted at /content/drive` 为成功依据。

已验收归档 `dataset.zip` 为 337,607 字节，SHA256 为 `af22b79087c44a6fd8e3148dc27f14bda8c7192aeff2e18805b6c295912c6ee5`。实际模型 4–256 顶点、2–417 面；训练归档不含纹理，原始 GLB 留在缓存。最终已执行 Drive 写入刷新和卸载，下次使用先重新挂载。

挂载位置：找到包含 `from google.colab import drive` 和 `drive.mount("/content/drive")` 的代码单元，点击它左侧的圆形 **▶**；也可点击该代码单元后按 **Shift+Enter**。弹窗中选择 **Connect to Google Drive**，再在 Google 授权页选择本人账号、检查权限并继续。以单元输出 `Mounted at /content/drive` 为挂载成功依据，不能只看授权窗口关闭。

原始数据准备模板的顺序：加载源码 → Google 授权挂载 Drive → 下载/转换 150 件 → 复制 ZIP 到 `/content` 并校验 → 训练器预检。模板本身不训练；用户 Drive 历史笔记本后来追加了本次训练单元。数据默认保存位置：

```text
MyDrive/ai-mesh/datasets/objaverse-static-v1/
  cache/             原始 GLB、元数据、下载 SHA256 侧车
  meshes/            数值 NPZ，保留原三角连接，不自动焊接/减面
  train.json         自重建清单，只有 source，没有伪造 target/category
  val.json / test.json
  provenance.json    UID、来源、作者、原许可、粗类别、SHA256、划分
  rejected.json      下载失败/不支持格式/容量超限/重复几何
  dataset.zip        训练数据归档；复制到 Colab 临时磁盘使用
  archive.json       归档大小和 SHA256
  summary.json       实际数量、划分、粗类别覆盖与限制
```

默认固定 Objaverse revision `556637099bf4fa79ea7b239d0d9c328b8a2e9ac8`；读取 4 个元数据分片，静态资产仅选择上游许可标记 `by`/`cc0`，版本未提供时如实保留未知，不统一改写许可。单 GLB 上限 8 MiB，本次下载上限 1 GiB。压缩、蒙皮/动画、形变等不支持输入会记录并跳过；保留 UV 拆点，因此实际顶点数可能大于元数据。

中断后重跑数据单元会校验并复用下载缓存；完整发布后不覆盖现有数据集。更改参数应改用新目录。若分片中不足 150 件，会保存可用子集并显示未完成，不能把请求数当实际数。粗类别来自源元数据，只用于轮换采样；几何指纹不保证发现所有旋转或语义近似副本。

独立脚本等价入口（没有对应 npm script）：

```bash
python3 -m meshcodec.objaverse --output /content/drive/MyDrive/ai-mesh/datasets/objaverse-static-v1 --limit 150 --shards 4
```

Drive 挂载后无需再“上传到 Colab”，从挂载路径读取或复制即可。训练大量小文件时复制归档到临时磁盘，符合 [Colab 官方 I/O 建议](https://research.google.com/colaboratory/faq.html)。临时磁盘会随 runtime 回收，Drive 中的归档仍应作为持久副本。

新建 Colab 笔记本，在“运行时 → 更改运行时类型”选择 GPU。具体 GPU 和可用时长由平台动态分配，不保证固定型号；虚拟机可能因空闲或寿命限制被回收。见 [Colab 官方 FAQ](https://research.google.com/colaboratory/faq.html)。

下载本工程准备的 `ai-mesh-colab-source-20261128.zip`，在 Colab 左侧文件栏上传到 `/content/`，然后在代码单元运行：

```python
import sys
import zipfile
from pathlib import Path

assert sys.version_info >= (3, 11), "当前源码要求 Python 3.11+"
archive = Path("/content/ai-mesh-colab-source-20261128.zip")
assert not Path("/content/ai-mesh").exists(), "源码目录已存在，请先确认已有内容"
with zipfile.ZipFile(archive) as bundle:
    assert bundle.testzip() is None
    for entry in bundle.infolist():
        destination = (Path("/content") / entry.filename).resolve()
        assert destination.is_relative_to(Path("/content/ai-mesh")), "归档路径超出源码目录"
    bundle.extractall("/content")
```

准备轻量依赖；保留 Colab 的 CUDA PyTorch，不直接用 requirements 重装 torch：

```python
%pip install "numpy>=1.26" "safetensors>=0.4" "pytest>=8"
```

```python
import torch
print("PyTorch:", torch.__version__)
assert torch.cuda.is_available(), "未获得可用 CUDA GPU，请检查运行时类型"
gpu = torch.cuda.get_device_properties(0)
print("GPU:", gpu.name, "显存 GiB:", gpu.total_memory / 1024**3)
```

首次先用 tiny 配置检验环境。不要从显卡型号推断任意高模都能装入显存；当前输入特征仍全量驻留设备，LoRA 也不能消除输入激活占用。

## 2. 挂载 Drive，训练一个短样例并保存

此步骤会由 Google 请求你授权 Drive，代码不会获取账号密码。

```python
from google.colab import drive
drive.mount("/content/drive")
```

下面一个单元完成训练、保存副本及 SHA-256 校验。输出用新名称，不覆盖已有实验：

```python
import hashlib
import shutil
import subprocess
import uuid

project = Path("/content/ai-mesh")
run_name = "codec-" + uuid.uuid4().hex[:12]
local_output = project / "outputs" / run_name
drive_output = Path("/content/drive/MyDrive/ai-mesh/runs") / run_name

command = [sys.executable, "-m", "meshcodec", "--device", "cuda", "train",
           "--config", "examples/tiny.json",
           "--dataset", "examples/reconstruct.json",
           "--epochs", "200", "--lr", "0.003", "--output", str(local_output)]
subprocess.run(command, cwd=project, check=True)

shutil.copytree(local_output, drive_output)
for source in local_output.rglob("*"):
    if source.is_file():
        destination = drive_output / source.relative_to(local_output)
        with source.open("rb") as a, destination.open("rb") as b:
            assert hashlib.file_digest(a, "sha256").digest() == hashlib.file_digest(b, "sha256").digest()
print("已校验并保存：", drive_output)
```

这是几何 codec 训练，不包含 Qwen。GPU 浮点行为可能与 CPU 略有差异，不能要求损失与本地示例逐位相同。

## 3. 换成真实高低模数据

把数据作为 ZIP 上传或放到 Drive，再复制、解压到 `/content/dataset/`；保持模型和 JSON 的相对路径。频繁读取大量小文件应在 Colab 本地磁盘进行，官方也建议先把 Drive 归档复制到虚拟机再解压。见 [Drive I/O 建议](https://research.google.com/colaboratory/faq.html)。

清单示例：

```json
{
  "samples": [
    {"source": "meshes/high.obj", "target": "meshes/low.obj", "category": "equipment"}
  ]
}
```

将训练单元的 `--dataset` 改成 `/content/dataset/train.json`，`--config` 改成你的训练配置。`tiny.json` 仅容纳输出 16 顶点/24 面，真实目标通常需提高 `max_vertices`/`max_faces`；必须据低模规模和实际显存设置，不能截断高模凑容量。配对模型要在同一坐标系、都是三角面；支持数值 NPZ，禁止 object/pickle。不要把整个数据包作为 JSON 清单传入。

默认完整配置采用 256 个全局 token、32 个重建 latent、256 顶点/512 面输出容量，支持多档全局训练。大高模和大输出容量尚未完成 GPU 验收；先用一对模型跑少量 epoch（至少覆盖所有全局档位），检查峰值，再扩大数据。记录原资产划分，避免同一模型的细分版本跨训练与验证集。

## 4. 在已训练底模上训练 LoRA

先把匹配的**完整底模目录**从 Drive 复制到 `/content/base-codec/`，目录包含 `manifest.json`、`model.safetensors`，不是只有一个权重文件。把第 2 节训练单元的 command 改为以下参数，并使用新的输出名称：

```python
command = [sys.executable, "-m", "meshcodec", "--device", "cuda", "train",
           "--base-checkpoint", "/content/base-codec", "--lora-rank", "4", "--lora-alpha", "4",
           "--dataset", "/content/dataset/train.json",
           "--epochs", "100", "--output", str(local_output)]
```

不传新结构配置，沿用底模规格。LoRA 目录只保存增量，推理必须同时提供匹配的完整底模；两者都要备份到 Drive。已有 SQuadGen LoRA 不能用在这个新 codec 上。模型的目标容量若不够，应先重新设计/训练底模，不能用修改配置的方式把 adapter 强行加载。

## 5. 训练后生成低模候选

对于配对训练得到的 checkpoint：

```python
command = [sys.executable, "-m", "meshcodec", "--device", "cuda", "infer",
           "--checkpoint", str(local_output),
           "--input", "/content/dataset/meshes/high.obj",
           "--mode", "retop_candidate", "--target-faces", "100",
           "--output", "/content/low-candidate.obj"]
# 如果 local_output 是 LoRA 目录，额外添加匹配的基础模型：
# command += ["--base-checkpoint", "/content/base-codec"]
result = subprocess.run(command, cwd=project)
print("退出码：", result.returncode)
```

`100` 是示意面数，必须落在底模输出容量内并尽量覆盖训练时的面数分布。自重建样例使用 `reconstruct` 且省略 `--target-faces`。退出码 0 仅表示候选通过基础检查；2 表示候选已导出但基本检查失败；1 是输入/执行错误。下载 OBJ 和同名 `.quality.json` 一起检查，不把面数达标当作人物布线合格。

## 当前中断边界

本节原 `meshcodec train` 只在全部 epoch 完成后保存。新版 `meshcodec.refine` 已提供周期完整权重快照和 warm start，见顶部；两者均尚无优化器/随机状态精确恢复或 `--resume`。Drive 最终备份不能找回未保存进度。LoRA 重训不是精确断点续训，也不能将 adapter 当完整底模再次适配。

当前未完成 Colab 上的项目训练/显存实测、混合精度、真实资产泛化与 Qwen 对齐。源码包不含私有数据、训练权重或账号凭据。

## 2026-11-29 当前账号可用性复查

通过Vivaldi 9222实际打开原数据准备笔记本，并新建[独立环境检查笔记本](https://colab.research.google.com/drive/1D4X4h7SXkkuFEd4g9SgoSA5qjYWV_-jW)。网页和Google登录正常；CPU后端曾显示已连接（系统RAM约12.67GB），选择T4并尝试执行小型CUDA检查时，Colab明确提示：`You cannot currently connect to a GPU due to usage limits in Colab.` 当前GPU配额受限，未分配GPU，诊断未完成；不能报告GPU型号/显存或训练峰值。

本次未购买算力、下载权重、安装依赖或启动真实训练。未重新挂载Drive，因此旧数据集和训练归档的当前存在性未复核。保留检查代码供配额恢复后重试；不反复请求GPU。页面未提供确定恢复时间。当前Qwen无DiT生成入口仍待实现，配额恢复也不代表生成训练代码已经就绪。
